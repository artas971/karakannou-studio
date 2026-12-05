import os

os.environ["KMP_DUPLICATE_LIB_OK"] = "TRUE"
os.environ.setdefault("OMP_NUM_THREADS", "4")

import argparse
import difflib
import json
import re
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

import numpy as np

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")


def emit(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, ensure_ascii=True), flush=True)


def make_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def decode_audio_stereo_44k(input_path: str) -> np.ndarray:
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-i",
        input_path,
        "-vn",
        "-f",
        "f32le",
        "-acodec",
        "pcm_f32le",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=False)
    if proc.returncode != 0 or not proc.stdout:
        err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg decode failed: {err_msg or 'empty audio stream'}")

    pcm = np.frombuffer(proc.stdout, dtype=np.float32)
    usable = (pcm.size // 2) * 2
    if usable == 0:
        raise RuntimeError("Le fichier ne contient aucune piste audio exploitable.")
    stereo = pcm[:usable].reshape(-1, 2).T.copy()
    return stereo


def encode_mp3_from_stereo_44k(stereo: np.ndarray, out_path: str) -> None:
    clipped = np.clip(stereo, -0.99, 0.99).T.astype(np.float32)
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-f",
        "f32le",
        "-acodec",
        "pcm_f32le",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-i",
        "-",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "256k",
        out_path,
    ]
    proc = subprocess.run(cmd, input=clipped.tobytes(), capture_output=True, check=False)
    if proc.returncode != 0:
        err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg MP3 encode failed: {err_msg}")


def separate_with_demucs(stereo: np.ndarray, out_dir: Path) -> tuple[str, str, np.ndarray]:
    import torch
    from torchaudio.pipelines import HDEMUCS_HIGH_MUSDB_PLUS

    emit({"type": "progress", "pct": 12, "stage": "Chargement du modèle neuronal Hybrid Demucs..."})
    torch.set_num_threads(max(1, min(8, os.cpu_count() or 4)))

    bundle = HDEMUCS_HIGH_MUSDB_PLUS
    model = bundle.get_model()
    model.eval()

    sr = int(bundle.sample_rate)
    wav = torch.from_numpy(stereo.copy())
    ref = wav.mean(0)
    mean = ref.mean()
    std = ref.std() + 1e-8
    wav_norm = (wav - mean) / std

    total_samples = wav_norm.shape[1]
    segment_len = int(10.0 * sr)
    overlap = int(1.0 * sr)
    step = max(1, segment_len - overlap)

    if total_samples <= segment_len:
        starts = [0]
    else:
        starts = list(range(0, total_samples, step))
        if len(starts) > 1 and starts[-1] + overlap >= total_samples:
            starts.pop()

    n_sources = len(model.sources)
    accum = torch.zeros((n_sources, 2, total_samples), dtype=torch.float32)
    weights = torch.zeros(total_samples, dtype=torch.float32)

    fade = min(overlap, segment_len // 4)
    total_chunks = len(starts)

    with torch.no_grad():
        for idx, start in enumerate(starts):
            end = min(total_samples, start + segment_len)
            chunk = wav_norm[:, start:end]
            orig_len = chunk.shape[1]
            if orig_len < sr:
                pad = sr - orig_len
                chunk = torch.nn.functional.pad(chunk, (0, pad))

            out_chunk = model(chunk.unsqueeze(0))[0, :, :, :orig_len]

            w = torch.ones(orig_len, dtype=torch.float32)
            if idx > 0 and fade > 0 and orig_len > fade:
                w[:fade] = torch.linspace(0.0, 1.0, fade)
            if idx < total_chunks - 1 and fade > 0 and orig_len > fade:
                w[-fade:] = torch.linspace(1.0, 0.0, fade)

            accum[:, :, start:end] += out_chunk * w.view(1, 1, -1)
            weights[start:end] += w

            pct = 18 + int(((idx + 1) / total_chunks) * 44)
            emit(
                {
                    "type": "progress",
                    "pct": pct,
                    "stage": f"Séparation IA Voix / Instrumental ({idx + 1}/{total_chunks})...",
                }
            )

    weights = torch.clamp(weights, min=1e-6)
    sources = (accum / weights.view(1, 1, -1)) * std + mean

    # model.sources = ['drums', 'bass', 'other', 'vocals']
    vocals_idx = model.sources.index("vocals")
    vocals_tensor = sources[vocals_idx]
    inst_indices = [i for i in range(n_sources) if i != vocals_idx]
    inst_tensor = sum(sources[i] for i in inst_indices)

    vocals_np = vocals_tensor.numpy()
    inst_np = inst_tensor.numpy()

    emit({"type": "progress", "pct": 64, "stage": "Encodage des pistes MP3 séparées..."})
    inst_path = str(out_dir / "instrumental.mp3")
    vocals_path = str(out_dir / "vocals.mp3")
    encode_mp3_from_stereo_44k(inst_np, inst_path)
    encode_mp3_from_stereo_44k(vocals_np, vocals_path)
    return inst_path, vocals_path, vocals_np


def separate_with_dsp_fast(stereo: np.ndarray, input_path: str, out_dir: Path) -> tuple[str, str, np.ndarray]:
    emit({"type": "progress", "pct": 25, "stage": "Séparation spectrale rapide (DSP)..."})
    inst_path = str(out_dir / "instrumental.mp3")
    vocals_path = str(out_dir / "vocals.mp3")

    # Check if L and R are virtually identical (mono source)
    diff_rms = float(np.sqrt(np.mean((stereo[0] - stereo[1]) ** 2)))
    sum_rms = float(np.sqrt(np.mean((stereo[0] + stereo[1]) ** 2))) + 1e-6
    is_mono_like = (diff_rms / sum_rms) < 0.02

    if is_mono_like:
        inst_filter = "equalizer=f=1000:t=q:w=1.2:g=-14,equalizer=f=2400:t=q:w=1.4:g=-12"
    else:
        inst_filter = (
            "asplit[l][r];"
            "[l]lowpass=f=150[low];"
            "[r]highpass=f=150,pan=stereo|c0=0.9*(c0-c1)|c1=0.9*(c1-c0)[side];"
            "[low][side]amix=inputs=2:normalize=0"
        )

    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", input_path, "-vn", "-af", inst_filter, "-c:a", "libmp3lame", "-b:a", "256k", inst_path],
        check=True,
        capture_output=True,
    )

    vocal_filter = "pan=stereo|c0=0.5*(c0+c1)|c1=0.5*(c0+c1),highpass=f=180,lowpass=f=4800"
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", input_path, "-vn", "-af", vocal_filter, "-c:a", "libmp3lame", "-b:a", "256k", vocals_path],
        check=True,
        capture_output=True,
    )

    vocals_np = decode_audio_stereo_44k(vocals_path)
    emit({"type": "progress", "pct": 64, "stage": "Pistes séparées prêtes..."})
    return inst_path, vocals_path, vocals_np


def normalize_token(token: str) -> str:
    cleaned = re.sub(r"[^\w]", "", token.lower(), flags=re.UNICODE)
    return cleaned


def parse_reference_lines(raw_text: str) -> list[dict[str, Any]]:
    raw_lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
    parsed: list[dict[str, Any]] = []

    for raw in raw_lines:
        singer = "solo"
        intent = "normal"
        clean = raw

        if re.search(r"\[c1\]|\[chanteur\s*1\]", clean, flags=re.I):
            singer = "singer1"
        elif re.search(r"\[c2\]|\[chanteur\s*2\]", clean, flags=re.I):
            singer = "singer2"
        elif re.search(r"\[duo\]|\[ensemble\]|\[tous\]", clean, flags=re.I):
            singer = "both"

        if re.search(r"\[fort\]|\[puissant\]", clean, flags=re.I):
            intent = "powerful"
        elif re.search(r"\[doux\]|\[murmure\]", clean, flags=re.I):
            intent = "soft"
        elif re.search(r"\[tenue\]|\[long\]", clean, flags=re.I):
            intent = "sustained"
        elif re.search(r"\[rapide\]|\[rap\]", clean, flags=re.I):
            intent = "fast"

        clean = re.sub(r"\[[^\]]+\]", "", clean).strip()
        if not clean:
            continue

        tokens = [t for t in clean.split() if t]
        # Wrap overly long lines (> 44 chars) cleanly while keeping tags
        chunks: list[list[str]] = []
        cur: list[str] = []
        cur_len = 0
        for tok in tokens:
            if cur and cur_len + len(tok) + 1 > 44:
                chunks.append(cur)
                cur = [tok]
                cur_len = len(tok)
            else:
                cur.append(tok)
                cur_len += len(tok) + 1
        if cur:
            chunks.append(cur)

        for chunk in chunks:
            parsed.append({"tokens": chunk, "singer": singer, "intent": intent})

    return parsed


def group_whisper_words_into_lines(words: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not words:
        return []

    lines: list[dict[str, Any]] = []
    cur_words: list[dict[str, Any]] = []
    cur_chars = 0

    for w in words:
        text = w["word"].strip()
        if not text:
            continue

        if cur_words:
            gap = w["start"] - cur_words[-1]["endTime"]
            prev_text = cur_words[-1]["text"]
            ends_sentence = prev_text.endswith((".", "!", "?", ";"))
            too_long = (cur_chars + len(text) + 1 > 40) or (len(cur_words) >= 7)
            if gap >= 0.48 or ends_sentence or too_long:
                lines.append(
                    {
                        "id": make_id("line"),
                        "words": cur_words,
                        "singer": "solo",
                        "intent": "normal",
                        "startTime": cur_words[0]["startTime"],
                        "endTime": cur_words[-1]["endTime"],
                    }
                )
                cur_words = []
                cur_chars = 0

        start = round(max(0.0, float(w["start"])), 3)
        end = round(max(start + 0.14, float(w["end"])), 3)
        if cur_words and start < cur_words[-1]["endTime"]:
            start = cur_words[-1]["endTime"]
            end = round(max(start + 0.12, end), 3)

        cur_words.append(
            {
                "id": make_id("w"),
                "text": text,
                "startTime": start,
                "endTime": end,
            }
        )
        cur_chars += len(text) + 1

    if cur_words:
        lines.append(
            {
                "id": make_id("line"),
                "words": cur_words,
                "singer": "solo",
                "intent": "normal",
                "startTime": cur_words[0]["startTime"],
                "endTime": cur_words[-1]["endTime"],
            }
        )

    return lines


def align_reference_lyrics_to_whisper(
    ref_lines: list[dict[str, Any]],
    whisper_words: list[dict[str, Any]],
    duration_sec: float,
) -> list[dict[str, Any]]:
    flat_user: list[dict[str, Any]] = []
    for l_idx, line in enumerate(ref_lines):
        for w_idx, tok in enumerate(line["tokens"]):
            flat_user.append(
                {
                    "line_idx": l_idx,
                    "word_idx": w_idx,
                    "text": tok,
                    "norm": normalize_token(tok),
                    "start": None,
                    "end": None,
                }
            )

    if not flat_user:
        return []

    if not whisper_words:
        cursor = min(1.5, duration_sec * 0.1)
        for item in flat_user:
            item["start"] = round(cursor, 3)
            item["end"] = round(min(duration_sec, cursor + 0.4), 3)
            cursor = item["end"] + 0.05
    else:
        user_norms = [u["norm"] for u in flat_user]
        whisp_norms = [normalize_token(w["word"]) for w in whisper_words]
        matcher = difflib.SequenceMatcher(None, user_norms, whisp_norms, autojunk=False)

        for tag, i1, i2, j1, j2 in matcher.get_opcodes():
            if tag == "equal":
                for offset in range(i2 - i1):
                    ww = whisper_words[j1 + offset]
                    flat_user[i1 + offset]["start"] = float(ww["start"])
                    flat_user[i1 + offset]["end"] = max(float(ww["start"]) + 0.12, float(ww["end"]))
            elif tag == "replace":
                span_start = float(whisper_words[j1]["start"])
                span_end = max(span_start + 0.25, float(whisper_words[j2 - 1]["end"]))
                weights = [max(1, len(flat_user[k]["norm"] or flat_user[k]["text"])) for k in range(i1, i2)]
                total_w = sum(weights) or 1
                cur_t = span_start
                for k, wt in zip(range(i1, i2), weights):
                    dur = (span_end - span_start) * (wt / total_w)
                    flat_user[k]["start"] = cur_t
                    flat_user[k]["end"] = cur_t + max(0.1, dur - 0.02)
                    cur_t += dur

        # Interpolate remaining gaps (insertions in user lyrics not matched by Whisper)
        n = len(flat_user)
        idx = 0
        while idx < n:
            if flat_user[idx]["start"] is not None:
                idx += 1
                continue
            gap_start = idx
            while idx < n and flat_user[idx]["start"] is None:
                idx += 1
            gap_end = idx

            prev_end = flat_user[gap_start - 1]["end"] if gap_start > 0 else max(0.4, whisper_words[0]["start"] - 0.45 * (gap_end - gap_start))
            next_start = flat_user[gap_end]["start"] if gap_end < n else min(duration_sec, prev_end + 0.45 * (gap_end - gap_start))

            if next_start <= prev_end:
                next_start = min(duration_sec, prev_end + 0.35 * (gap_end - gap_start))

            weights = [max(1, len(flat_user[k]["norm"] or flat_user[k]["text"])) for k in range(gap_start, gap_end)]
            total_w = sum(weights) or 1
            cur_t = max(0.0, prev_end + 0.02)
            avail = max(0.15 * (gap_end - gap_start), next_start - cur_t)
            for k, wt in zip(range(gap_start, gap_end), weights):
                dur = avail * (wt / total_w)
                flat_user[k]["start"] = cur_t
                flat_user[k]["end"] = cur_t + max(0.1, dur - 0.02)
                cur_t += dur

    # Rebuild structured KaraokeLines with strict monotonic boundaries
    out_lines: list[dict[str, Any]] = []
    by_line: dict[int, list[dict[str, Any]]] = {}
    for item in flat_user:
        by_line.setdefault(item["line_idx"], []).append(item)

    last_end = 0.0
    for l_idx, meta in enumerate(ref_lines):
        items = by_line.get(l_idx, [])
        if not items:
            continue
        words_out: list[dict[str, Any]] = []
        for it in items:
            s = max(last_end, float(it["start"] or 0.0))
            e = max(s + 0.12, float(it["end"] or (s + 0.35)))
            s = round(s, 3)
            e = round(e, 3)
            last_end = e
            words_out.append(
                {
                    "id": make_id("w"),
                    "text": it["text"],
                    "startTime": s,
                    "endTime": e,
                }
            )
        out_lines.append(
            {
                "id": make_id("line"),
                "words": words_out,
                "singer": meta["singer"],
                "intent": meta["intent"],
                "startTime": words_out[0]["startTime"],
                "endTime": words_out[-1]["endTime"],
            }
        )

    return out_lines


def infer_vocal_intents(lines: list[dict[str, Any]], vocals_stereo: np.ndarray, sr: int = 44100) -> None:
    if not lines or vocals_stereo.shape[1] == 0:
        return

    mono = vocals_stereo.mean(axis=0)
    rms_per_line: list[float] = []
    for line in lines:
        s_idx = max(0, min(mono.size - 1, int(line["startTime"] * sr)))
        e_idx = max(s_idx + 1, min(mono.size, int(line["endTime"] * sr)))
        seg = mono[s_idx:e_idx]
        rms = float(np.sqrt(np.mean(seg ** 2))) if seg.size > 0 else 0.0
        rms_per_line.append(rms)

    non_zero = [r for r in rms_per_line if r > 1e-5]
    median_rms = float(np.median(non_zero)) if non_zero else 0.0

    for line, rms in zip(lines, rms_per_line):
        if line.get("intent", "normal") != "normal":
            continue
        words = line["words"]
        max_word_dur = max((w["endTime"] - w["startTime"] for w in words), default=0.0)
        line_dur = max(0.25, line["endTime"] - line["startTime"])
        wps = len(words) / line_dur

        if max_word_dur >= 1.15:
            line["intent"] = "sustained"
        elif median_rms > 0 and rms >= median_rms * 1.32:
            line["intent"] = "powerful"
        elif median_rms > 0 and rms <= median_rms * 0.68:
            line["intent"] = "soft"
        elif wps >= 4.2:
            line["intent"] = "fast"


def transcribe_and_sync(
    audio_path: str,
    duration_sec: float,
    whisper_model_name: str,
    language: str,
    reference_lyrics: str,
    vocals_stereo: np.ndarray,
) -> tuple[list[dict[str, Any]], str]:
    from faster_whisper import WhisperModel

    emit({"type": "progress", "pct": 68, "stage": f"Chargement Whisper ({whisper_model_name})..."})
    try:
        model = WhisperModel(whisper_model_name, device="cpu", compute_type="int8", local_files_only=True)
    except Exception:
        model = WhisperModel(whisper_model_name, device="cpu", compute_type="int8", local_files_only=False)

    lang_arg = None if language == "auto" else language
    hint = None
    if reference_lyrics.strip():
        cleaned_hint = re.sub(r"\[[^\]]+\]", "", reference_lyrics).strip()
        hint = " ".join(cleaned_hint.split())[:420]

    def run_pass(use_vad: bool) -> tuple[list[dict[str, Any]], str]:
        segments_iter, info = model.transcribe(
            audio_path,
            language=lang_arg,
            word_timestamps=True,
            vad_filter=use_vad,
            vad_parameters={"min_silence_duration_ms": 280} if use_vad else None,
            initial_prompt=hint,
        )
        words_collected: list[dict[str, Any]] = []
        for seg in segments_iter:
            if seg.words:
                for w in seg.words:
                    if w.word and w.word.strip():
                        words_collected.append(
                            {
                                "word": w.word.strip(),
                                "start": float(w.start),
                                "end": float(w.end),
                            }
                        )
            elif seg.text and seg.text.strip():
                tokens = seg.text.strip().split()
                dur = max(0.2, float(seg.end) - float(seg.start))
                step = dur / len(tokens)
                for idx, tok in enumerate(tokens):
                    words_collected.append(
                        {
                            "word": tok,
                            "start": float(seg.start) + idx * step,
                            "end": float(seg.start) + (idx + 0.9) * step,
                        }
                    )
            pct = 72 + int(min(1.0, float(seg.end) / max(1.0, duration_sec)) * 22)
            emit({"type": "progress", "pct": pct, "stage": "Synchronisation IA des paroles..."})
        return words_collected, getattr(info, "language", lang_arg or "fr")

    emit({"type": "progress", "pct": 72, "stage": "Analyse et horodatage vocal IA..."})
    whisper_words, detected_lang = run_pass(use_vad=True)
    if not whisper_words:
        whisper_words, detected_lang = run_pass(use_vad=False)

    emit({"type": "progress", "pct": 95, "stage": "Mise en forme des lignes et intentions vocales..."})
    if reference_lyrics.strip():
        ref_lines = parse_reference_lines(reference_lyrics)
        lines = align_reference_lyrics_to_whisper(ref_lines, whisper_words, duration_sec)
    else:
        lines = group_whisper_words_into_lines(whisper_words)

    infer_vocal_intents(lines, vocals_stereo)
    return lines, detected_lang


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--mode", choices=["full", "separate-only", "sync-only"], default="full")
    parser.add_argument("--sep-engine", choices=["demucs", "dsp-fast"], default="demucs")
    parser.add_argument("--whisper-model", default="small")
    parser.add_argument("--language", default="auto")
    parser.add_argument("--lyrics-file", default="")
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    emit({"type": "progress", "pct": 5, "stage": "Extraction et décodage audio via FFmpeg..."})
    stereo = decode_audio_stereo_44k(args.input)
    duration_sec = round(float(stereo.shape[1] / 44100.0), 2)

    has_stems = False
    vocals_path = args.input
    vocals_np = stereo

    if args.mode in ("full", "separate-only"):
        if args.sep_engine == "demucs":
            _, vocals_path, vocals_np = separate_with_demucs(stereo, out_dir)
        else:
            _, vocals_path, vocals_np = separate_with_dsp_fast(stereo, args.input, out_dir)
        has_stems = True

    lines: list[dict[str, Any]] = []
    detected_lang = args.language
    if args.mode in ("full", "sync-only"):
        reference_lyrics = ""
        if args.lyrics_file and Path(args.lyrics_file).exists():
            reference_lyrics = Path(args.lyrics_file).read_text(encoding="utf-8", errors="replace")

        lines, detected_lang = transcribe_and_sync(
            audio_path=vocals_path,
            duration_sec=duration_sec,
            whisper_model_name=args.whisper_model,
            language=args.language,
            reference_lyrics=reference_lyrics,
            vocals_stereo=vocals_np,
        )

    emit(
        {
            "type": "result",
            "pct": 100,
            "durationSec": duration_sec,
            "detectedLanguage": detected_lang,
            "hasStems": has_stems,
            "lines": lines,
        }
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        sys.exit(1)

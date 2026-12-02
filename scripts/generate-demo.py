#!/usr/bin/env python3
"""Generate the original KarakAnnou demo catalogue; Python standard library only.

No network access, external recordings, samples or third-party melodies are used.
WAV files are intentionally stored outside the public web directory.
"""
from __future__ import annotations

import argparse
import functools
import json
import math
import random
import wave
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RATE = 22_050
TAU = 2 * math.pi

SONGS = [
    dict(id=1, slug="nuit-electrique", title="Nuit électrique", genre="Electro", duration=74, bpm=104,
         difficulty="Facile", premium=False, color="#b7a3ff", key=57, progression=[0, 5, 3, 7],
         description="Des synthés doux, une basse ronde et une nuit à inventer ensemble.",
         lines=["La ville s'allume à chacun de nos pas", "Un éclat de lune accompagne nos voix",
                "On laisse derrière nous le bruit de la journée", "Ce soir, on a le temps de recommencer",
                "Nuit électrique, emmène-moi plus loin", "Nos cœurs en musique dessinent le chemin",
                "Les étoiles dansent au-dessus des toits", "Et chaque lumière ressemble un peu à toi",
                "Nuit électrique, on garde ce refrain", "Pour faire de demain un nouveau matin"]),
    dict(id=2, slug="sous-les-etoiles", title="Sous les étoiles", genre="Zouk", duration=76, bpm=94,
         difficulty="Facile", premium=False, color="#ffb98e", key=60, progression=[0, 5, 9, 7],
         description="Un balancement chaleureux et un refrain pour les soirées au grand air.",
         lines=["Le vent nous raconte des histoires de mer", "Tes mains dans les miennes, on oublie l'hiver",
                "La nuit se balance au rythme de nos pas", "Il suffit d'un sourire pour rester là",
                "Sous les étoiles, on chante doucement", "Un air qui voyage et revient avec le vent",
                "La plage est un monde où le temps ralentit", "Nos voix se répondent et le ciel nous sourit",
                "Sous les étoiles, encore un petit moment", "On garde cette danse au milieu des vivants"]),
    dict(id=3, slug="les-jours-dores", title="Les jours dorés", genre="Pop", duration=70, bpm=108,
         difficulty="Facile", premium=True, color="#ffc85e", key=62, progression=[0, 7, 9, 5],
         description="Une pop lumineuse pour réveiller la voix et ouvrir les fenêtres.",
         lines=["J'ouvre la fenêtre et le monde est nouveau", "Le soleil me souffle quelques mots tout chauds",
                "J'ai mis dans ma poche un morceau de ciel", "Pour voir la couleur des choses essentielles",
                "Les jours dorés, on les fait à deux", "Un pas de côté, un éclat dans les yeux",
                "On n'a pas besoin de courir plus vite", "Quand chaque seconde est une belle invite",
                "Les jours dorés nous attendent au coin", "Chantons leur lumière jusqu'au lendemain"]),
    dict(id=4, slug="a-contretemps", title="À contretemps", genre="Soul", duration=78, bpm=86,
         difficulty="Intermédiaire", premium=True, color="#a7b8ff", key=55, progression=[0, 5, 2, 7],
         description="Un piano feutré, un groove tranquille et de la place pour ta voix.",
         lines=["J'ai souvent marché au rythme des horloges", "Mais mon cœur préférait les chemins de traverse",
                "Aujourd'hui je prends le temps d'une pause", "Et j'écoute enfin la pluie qui nous berce",
                "À contretemps, je retrouve ma mesure", "Un souffle plus lent, une chanson plus sûre",
                "Il y a des silences qui savent nous parler", "Et des petits riens qu'on peut fredonner",
                "À contretemps, je suis là simplement", "Je donne ma voix au présent"]),
    dict(id=5, slug="bleu-lagon", title="Bleu lagon", genre="Zouk", duration=74, bpm=98,
         difficulty="Intermédiaire", premium=True, color="#72d3c9", key=59, progression=[0, 5, 7, 3],
         description="Une escapade en cadence, entre accords turquoise et percussions légères.",
         lines=["Un petit bateau s'éloigne du rivage", "J'emporte ton rire pour tout bagage",
                "Les nuages dessinent des îles au loin", "Nos chansons se croisent et se donnent la main",
                "Bleu lagon, laisse tourner la terre", "Bleu lagon, nos voix traversent l'air",
                "Le courant emporte les mots trop lourds", "Il ne nous reste que le goût du jour",
                "Bleu lagon, la lumière nous ressemble", "Bleu lagon, tant que l'on chante ensemble"]),
    dict(id=6, slug="on-danse-encore", title="On danse encore", genre="Pop", duration=66, bpm=118,
         difficulty="Facile", premium=True, color="#f49ac2", key=60, progression=[0, 9, 5, 7],
         description="Des accords rebondissants et un refrain qui met tout le monde debout.",
         lines=["On pousse les chaises et la soirée commence", "Une petite étincelle et tout reprend du sens",
                "Pas besoin de savoir où poser les pieds", "Il suffit de sourire et de se laisser porter",
                "On danse encore, on chante un peu plus fort", "La musique nous rassemble et nous emporte",
                "Les soucis attendront derrière la porte", "Ce soir, c'est la joie qui donne les notes",
                "On danse encore, tout près de l'aurore", "Un dernier refrain et puis un autre encore"]),
    dict(id=7, slug="minuit-solaire", title="Minuit solaire", genre="Electro", duration=64, bpm=120,
         difficulty="Intermédiaire", premium=True, color="#d3f087", key=57, progression=[0, 3, 5, 7],
         description="Un petit voyage électronique aux arpèges clairs et au rythme étoilé.",
         lines=["Minuit s'étire sur la ligne d'horizon", "Nos ombres se suivent au son des vibrations",
                "Le ciel a gardé un reflet de lumière", "Pour éclairer la route et nos rêves de travers",
                "Minuit solaire, nos yeux sont grands ouverts", "Un nouveau départ dans chaque courant d'air",
                "On change de couleur sans changer de voix", "La nuit devient le jour quand tu chantes avec moi",
                "Minuit solaire, le monde peut attendre", "Il nous reste un refrain à faire entendre"]),
    dict(id=8, slug="echo-de-nos-voix", title="L’écho de nos voix", genre="Soul", duration=76, bpm=92,
         difficulty="Intermédiaire", premium=True, color="#baa5d9", key=58, progression=[0, 5, 9, 7],
         description="Des harmonies veloutées pour finir la soirée sur une note de douceur.",
         lines=["J'ai gardé dans un coin de ma mémoire", "Le son de nos rires au milieu du soir",
                "Même quand la distance dessine des détours", "Une simple chanson nous ramène au jour",
                "L'écho de nos voix ne se perd pas", "Il trouve un chemin et revient vers toi",
                "Les saisons passent, les couleurs s'en vont", "Mais il reste toujours le cœur d'une chanson",
                "L'écho de nos voix fait danser le temps", "Et nous garde ensemble, tout simplement"]),
]


@functools.lru_cache(maxsize=2048)
def tone(midi: int, length: int, voice: str) -> array:
    frequency = 440 * 2 ** ((midi - 69) / 12)
    frames = max(1, length)
    sound = array('f')
    for i in range(frames):
        t = i / RATE
        phase = TAU * frequency * t
        if voice == 'bass':
            value = math.sin(phase) + 0.23 * math.sin(phase * 2)
            envelope = min(1, t / 0.012) * max(0, 1 - i / frames) ** 0.7
        elif voice == 'keys':
            value = math.sin(phase) + 0.22 * math.sin(phase * 2) + 0.07 * math.sin(phase * 3)
            envelope = min(1, t / 0.018) * math.exp(-2.2 * t) * min(1, (frames - i) / (RATE * 0.12))
        else:
            value = math.sin(phase + 0.05 * math.sin(TAU * 5 * t)) + 0.12 * math.sin(phase * 2)
            envelope = min(1, t / 0.025) * min(1, (frames - i) / (RATE * 0.1)) * math.exp(-1.2 * t)
        sound.append(value * envelope)
    return sound


@functools.lru_cache(maxsize=10)
def drum(kind: str) -> array:
    rng = random.Random(971 + len(kind))
    duration = {'kick': 0.22, 'snare': 0.15, 'hat': 0.065, 'rim': 0.055}[kind]
    sound = array('f')
    previous = 0.0
    for i in range(int(RATE * duration)):
        t = i / RATE
        noise = rng.uniform(-1, 1)
        if kind == 'kick':
            value = math.sin(TAU * (48 * t + 1.9 * (1 - math.exp(-t * 32)))) * math.exp(-t * 20)
        elif kind == 'snare':
            value = (0.68 * noise + 0.32 * math.sin(TAU * 185 * t)) * math.exp(-t * 26)
        elif kind == 'rim':
            value = (math.sin(TAU * 1100 * t) + 0.4 * noise) * math.exp(-t * 90)
        else:
            value = (noise - previous) * math.exp(-t * 75) * 0.55
        previous = noise
        sound.append(value)
    return sound


def mix(destination: array, source: array, start: float, gain: float) -> None:
    offset = int(start * RATE)
    if offset < 0 or offset >= len(destination):
        return
    count = min(len(source), len(destination) - offset)
    for i in range(count):
        destination[offset + i] += source[i] * gain


def render(song: dict, destination: Path) -> dict:
    beat = 60 / song['bpm']
    samples = array('f', [0.0]) * (RATE * song['duration'])
    bars = math.ceil(song['duration'] / (4 * beat))
    genre = song['genre']
    # Each demo uses a new, procedural motif with genre-specific harmony and groove.
    # Pitches are relative scale degrees, not quotations of an existing work.
    motifs = [
        [0, 4, 7, 9, 7, 4, 2, 4], [7, 4, 2, 0, 2, 4, 9, 7],
        [0, 2, 4, 7, 4, 9, 7, 2], [4, 7, 11, 9, 7, 4, 2, 0],
        [0, 7, 9, 7, 4, 2, 4, 7], [7, 9, 7, 4, 2, 4, 0, 2],
        [0, 3, 7, 10, 7, 5, 3, 7], [4, 2, 0, 7, 9, 7, 4, 2],
    ]
    motif = motifs[song['id'] - 1]
    for bar in range(bars):
        start = bar * 4 * beat
        root = song['key'] + song['progression'][bar % 4]
        minor = (genre == 'Electro') or (bar % 4 == 2)
        intervals = [0, 3 if minor else 4, 7] + ([10] if genre == 'Soul' else [])
        chord_positions = [0, 1.5, 3] if genre == 'Zouk' else [0, 2]
        for position in chord_positions:
            for interval in intervals:
                mix(samples, tone(root + interval, int(beat * 1.7 * RATE), 'keys'), start + position * beat, 0.09)
        for position, offset in [(0, -12), (1.5, -12), (2.5, -5), (3.5, -12)]:
            mix(samples, tone(root + offset, int(beat * 0.7 * RATE), 'bass'), start + position * beat, 0.24)
        for tick in range(8):
            swing = 0.075 * beat if genre == 'Soul' and tick % 2 else 0
            mix(samples, drum('hat'), start + tick * beat / 2 + swing, 0.035 if tick % 2 else 0.055)
        kicks = [0, 1, 2, 3] if genre == 'Electro' else ([0, 1.5, 2.75] if genre == 'Zouk' else [0, 2, 2.75])
        for position in kicks:
            mix(samples, drum('kick'), start + position * beat, 0.21)
        for position in [1, 3]:
            mix(samples, drum('snare' if genre != 'Zouk' else 'rim'), start + position * beat, 0.09)
        # Lead comes in after the first four beats, leaving space between phrases.
        if bar > 0:
            for note in range(4):
                pitch = song['key'] + 12 + motif[(note + (bar % 2) * 4) % len(motif)]
                if bar % 8 >= 4:
                    pitch += 12 if note == 3 else 0
                mix(samples, tone(pitch, int(beat * 0.66 * RATE), 'lead'), start + (note + 0.25) * beat, 0.075)
    peak = max(abs(sample) for sample in samples) or 1
    scale = 0.88 / peak
    pcm = array('h')
    square_sum = 0.0
    for i, value in enumerate(samples):
        fade = min(1.0, i / (RATE * 0.15), (len(samples) - i) / (RATE * 2.5))
        value = value * scale * fade
        square_sum += value * value
        pcm.append(round(value * 32767))
    import sys
    if sys.byteorder != 'little':
        pcm.byteswap()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(destination), 'wb') as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(pcm.tobytes())
    with wave.open(str(destination), 'rb') as wav:
        assert wav.getnchannels() == 1 and wav.getsampwidth() == 2 and wav.getframerate() == RATE
        assert wav.getnframes() == RATE * song['duration']
    rms = math.sqrt(square_sum / len(samples))
    assert 0.01 < rms < 0.7, 'Unexpected audio level'
    return {'file': destination.name, 'duration': song['duration'], 'rate': RATE, 'channels': 1,
            'sample_width': 2, 'peak_dbfs': round(20 * math.log10(0.88), 2),
            'rms_dbfs': round(20 * math.log10(rms), 2), 'bytes': destination.stat().st_size}


def catalogue_record(song: dict) -> dict:
    public_keys = ['id', 'slug', 'title', 'genre', 'duration', 'bpm', 'difficulty', 'premium', 'color', 'description']
    record = {key: song[key] for key in public_keys}
    record.update(artist='Studio KarakAnnou', artwork=f"/assets/covers/{song['id']:02d}.svg",
                  media_file=f"demo-{song['id']:02d}.wav")
    # Lyrics start after the instrumental introduction and leave an outro.
    step = (song['duration'] - 12) / len(song['lines'])
    record['lyrics'] = [{'time': round(4 + index * step, 2), 'text': line} for index, line in enumerate(song['lines'])]
    return record


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, default=ROOT / 'karakanou-studio')
    parser.add_argument('--metadata-only', action='store_true')
    args = parser.parse_args()
    data = args.project / 'data'
    media = args.project / 'var' / 'media'
    data.mkdir(parents=True, exist_ok=True)
    (data / 'demo-songs.json').write_text(json.dumps([catalogue_record(s) for s in SONGS], ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    report = []
    if not args.metadata_only:
        for song in SONGS:
            result = render(song, media / f"demo-{song['id']:02d}.wav")
            report.append(result)
            print(json.dumps(result), flush=True)
        (data / 'demo-audio-validation.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(f"Catalogue: {data / 'demo-songs.json'}", flush=True)


if __name__ == '__main__':
    main()

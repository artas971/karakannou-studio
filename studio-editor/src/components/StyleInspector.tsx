import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Sliders, Sparkles } from 'lucide-react';
import { FONT_OPTIONS, STYLE_PRESETS } from '../presets/stylePresets';
import type {
  CountdownMode,
  EntryAnimation,
  ExitAnimation,
  GuideMode,
  KaraokeStyleConfig,
  LayoutMode,
} from '../types/karaoke';

interface StyleInspectorProps {
  style: KaraokeStyleConfig;
  onChange: (next: KaraokeStyleConfig) => void;
}

const LAYOUT_OPTIONS: { value: LayoutMode; label: string; desc: string }[] = [
  { value: 'classic-2line', label: '2 Lignes Classique', desc: 'Alternance Haut/Bas sans saut' },
  { value: 'teleprompter-scroll', label: 'Prompteur Défilant', desc: 'Flux vertical centré 4 lignes' },
  { value: 'focus-single', label: 'Focus 1 Ligne Géante', desc: 'Ligne active + aperçu dessous' },
  { value: 'duet-split', label: 'Duo Gauche / Droite', desc: 'Sépare visuellement les chanteurs' },
];

const ENTRY_OPTIONS: { value: EntryAnimation; label: string }[] = [
  { value: 'slide-up', label: 'Glissement bas → haut' },
  { value: 'fade', label: 'Fondu progressif' },
  { value: 'pop', label: 'Zoom dynamique (Pop)' },
  { value: 'curtain', label: 'Rideau gauche → droite' },
  { value: 'instant', label: 'Apparition instantanée' },
];

const EXIT_OPTIONS: { value: ExitAnimation; label: string }[] = [
  { value: 'fade', label: 'Fondu sortant doux' },
  { value: 'float-up', label: 'Envol vers le haut' },
  { value: 'word-vanish', label: 'Effacement mot par mot' },
  { value: 'shrink-blur', label: 'Réduction + Flou' },
  { value: 'swipe-left', label: 'Glissement vers la gauche' },
  { value: 'instant', label: 'Disparition nette' },
];

const GUIDE_OPTIONS: { value: GuideMode; label: string }[] = [
  { value: 'wipe', label: 'Balayage continu au pixel' },
  { value: 'bouncing-ball', label: 'Balle rebondissante rythmique' },
  { value: 'wipe-and-ball', label: 'Balayage + Balle combinés' },
  { value: 'word-pop', label: 'Zoom & lueur sur le mot actif' },
  { value: 'laser-underline', label: 'Trait laser progressif dessous' },
];

const COUNTDOWN_OPTIONS: { value: CountdownMode; label: string }[] = [
  { value: 'dots', label: '4 billes rythmiques' },
  { value: 'numbers', label: 'Compte à rebours 3 - 2 - 1' },
  { value: 'bar', label: 'Barre de départ' },
  { value: 'none', label: 'Aucun décompte' },
];

export const StyleInspector: React.FC<StyleInspectorProps> = ({ style, onChange }) => {
  const [mode, setMode] = useState<'simple' | 'advanced'>('simple');
  const [openSection, setOpenSection] = useState<string>('states');

  const update = <K extends keyof KaraokeStyleConfig>(
    key: K,
    value: KaraokeStyleConfig[K],
  ) => {
    onChange({ ...style, [key]: value });
  };

  const toggleSection = (key: string) => {
    setOpenSection((prev) => (prev === key ? '' : key));
  };

  return (
    <div className="studio-inspector">
      {/* Mode Switch Header */}
      <div className="panel-tabs">
        <button
          type="button"
          className={`panel-tab ${mode === 'simple' ? 'active' : ''}`}
          onClick={() => setMode('simple')}
        >
          <Sparkles size={14} /> Simple
        </button>
        <button
          type="button"
          className={`panel-tab ${mode === 'advanced' ? 'active' : ''}`}
          onClick={() => setMode('advanced')}
        >
          <Sliders size={14} /> Précis
        </button>
      </div>

      <div className="panel-scroll">
        {mode === 'simple' ? (
          <>
            <div>
              <div className="section-label">Thèmes Instantanés (1 clic)</div>
              <div className="preset-grid">
                {STYLE_PRESETS.map((preset) => {
                  const isMatch =
                    preset.style.activeColor === style.activeColor &&
                    preset.style.layoutMode === style.layoutMode &&
                    preset.style.guideMode === style.guideMode;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`preset-card ${isMatch ? 'selected' : ''}`}
                      onClick={() => onChange({ ...preset.style })}
                    >
                      <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
                        {preset.accentSwatch.map((hex, i) => (
                          <span
                            key={i}
                            style={{
                              width: 14,
                              height: 14,
                              borderRadius: '50%',
                              background: hex,
                              border: '1px solid rgba(255,255,255,0.25)',
                            }}
                          />
                        ))}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: '#f8fafc' }}>
                        {preset.name}
                      </div>
                      <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 2 }}>
                        {preset.tagline}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="card">
              <div className="section-label">Réglages Essentiels</div>

              <div className="field-row">
                <span className="field-label">Affichage écran</span>
                <select
                  className="select"
                  style={{ width: 170 }}
                  value={style.layoutMode}
                  onChange={(e) => update('layoutMode', e.target.value as LayoutMode)}
                >
                  {LAYOUT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-row">
                <span className="field-label">Guidage chanteur</span>
                <select
                  className="select"
                  style={{ width: 170 }}
                  value={style.guideMode}
                  onChange={(e) => update('guideMode', e.target.value as GuideMode)}
                >
                  {GUIDE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-row">
                <span className="field-label">Retrait du texte</span>
                <select
                  className="select"
                  style={{ width: 170 }}
                  value={style.exitAnimation}
                  onChange={(e) => update('exitAnimation', e.target.value as ExitAnimation)}
                >
                  {EXIT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-row" style={{ marginTop: 10 }}>
                <span className="field-label">Taille ({style.fontSize}px)</span>
                <input
                  type="range"
                  min={28}
                  max={74}
                  value={style.fontSize}
                  onChange={(e) => update('fontSize', Number(e.target.value))}
                />
              </div>

              <div className="field-row">
                <span className="field-label">
                  Voile sombre fond ({Math.round(style.bgDimOpacity * 100)}%)
                </span>
                <input
                  type="range"
                  min={0}
                  max={0.85}
                  step={0.05}
                  value={style.bgDimOpacity}
                  onChange={(e) => update('bgDimOpacity', Number(e.target.value))}
                />
              </div>
            </div>

            <div className="card" style={{ background: 'rgba(34, 211, 238, 0.06)' }}>
              <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.45 }}>
                Astuce : passez en mode <strong>🎛️ Précis</strong> en haut pour régler
                l’opacité des mots à venir vs déjà lus, la durée d’anticipation, les
                couleurs Duo et les marges TV.
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Accordion 1: Temporal States (Upcoming vs Now vs Sung) */}
            <div className="accordion-item">
              <button
                type="button"
                className="accordion-header"
                onClick={() => toggleSection('states')}
              >
                <span>1. Plus tard / Maintenant / Déjà lu</span>
                {openSection === 'states' ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {openSection === 'states' && (
                <div className="accordion-body">
                  <div className="field-row">
                    <span className="field-label">
                      À lire plus tard
                      <span className="field-hint">Couleur avant chant</span>
                    </span>
                    <input
                      type="color"
                      value={style.upcomingColor}
                      onChange={(e) => update('upcomingColor', e.target.value)}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      Transparence ligne à venir ({Math.round(style.upcomingLineOpacity * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0.2}
                      max={1}
                      step={0.05}
                      value={style.upcomingLineOpacity}
                      onChange={(e) => update('upcomingLineOpacity', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      À lire maintenant (Solo)
                      <span className="field-hint">Mot chanté en direct</span>
                    </span>
                    <input
                      type="color"
                      value={style.activeColor}
                      onChange={(e) => update('activeColor', e.target.value)}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">Couleur Chanteur 1 / 2 / Duo</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <input
                        type="color"
                        title="Chanteur 1"
                        value={style.singer1Color}
                        onChange={(e) => update('singer1Color', e.target.value)}
                      />
                      <input
                        type="color"
                        title="Chanteur 2"
                        value={style.singer2Color}
                        onChange={(e) => update('singer2Color', e.target.value)}
                      />
                      <input
                        type="color"
                        title="Ensemble / Duo"
                        value={style.bothColor}
                        onChange={(e) => update('bothColor', e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      Déjà lu (qui disparaîtra)
                      <span className="field-hint">Couleur après chant</span>
                    </span>
                    <input
                      type="color"
                      value={style.sungColor}
                      onChange={(e) => update('sungColor', e.target.value)}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      Opacité déjà lu ({Math.round(style.sungWordOpacity * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0.1}
                      max={0.9}
                      step={0.05}
                      value={style.sungWordOpacity}
                      onChange={(e) => update('sungWordOpacity', Number(e.target.value))}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Accordion 2: Layout, Entry, Exit & Timings */}
            <div className="accordion-item">
              <button
                type="button"
                className="accordion-header"
                onClick={() => toggleSection('display')}
              >
                <span>2. Affichage, Temps &amp; Retrait</span>
                {openSection === 'display' ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {openSection === 'display' && (
                <div className="accordion-body">
                  <div className="field-row">
                    <span className="field-label">Disposition</span>
                    <select
                      className="select"
                      style={{ width: 165 }}
                      value={style.layoutMode}
                      onChange={(e) => update('layoutMode', e.target.value as LayoutMode)}
                    >
                      {LAYOUT_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field-row">
                    <span className="field-label">Entrée du texte</span>
                    <select
                      className="select"
                      style={{ width: 165 }}
                      value={style.entryAnimation}
                      onChange={(e) => update('entryAnimation', e.target.value as EntryAnimation)}
                    >
                      {ENTRY_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field-row">
                    <span className="field-label">Retrait du texte</span>
                    <select
                      className="select"
                      style={{ width: 165 }}
                      value={style.exitAnimation}
                      onChange={(e) => update('exitAnimation', e.target.value as ExitAnimation)}
                    >
                      {EXIT_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      Anticipation ({style.preRollSec.toFixed(1)}s)
                      <span className="field-hint">Affiché avant de chanter</span>
                    </span>
                    <input
                      type="range"
                      min={0.5}
                      max={5}
                      step={0.25}
                      value={style.preRollSec}
                      onChange={(e) => update('preRollSec', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      Maintien après ({style.postRollSec.toFixed(1)}s)
                      <span className="field-hint">Reste avant retrait</span>
                    </span>
                    <input
                      type="range"
                      min={0.1}
                      max={2.2}
                      step={0.1}
                      value={style.postRollSec}
                      onChange={(e) => update('postRollSec', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">Durée anim. retrait ({style.exitDurationMs}ms)</span>
                    <input
                      type="range"
                      min={100}
                      max={900}
                      step={40}
                      value={style.exitDurationMs}
                      onChange={(e) => update('exitDurationMs', Number(e.target.value))}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Accordion 3: Singer Guidance */}
            <div className="accordion-item">
              <button
                type="button"
                className="accordion-header"
                onClick={() => toggleSection('guide')}
              >
                <span>3. Guidage &amp; Intention Vocale</span>
                {openSection === 'guide' ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {openSection === 'guide' && (
                <div className="accordion-body">
                  <div className="field-row">
                    <span className="field-label">Style de guidage</span>
                    <select
                      className="select"
                      style={{ width: 165 }}
                      value={style.guideMode}
                      onChange={(e) => update('guideMode', e.target.value as GuideMode)}
                    >
                      {GUIDE_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field-row">
                    <span className="field-label">Décompte reprise</span>
                    <select
                      className="select"
                      style={{ width: 165 }}
                      value={style.countdownMode}
                      onChange={(e) => update('countdownMode', e.target.value as CountdownMode)}
                    >
                      {COUNTDOWN_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      Seuil pause décompte ({style.countdownGapSec}s)
                    </span>
                    <input
                      type="range"
                      min={2}
                      max={10}
                      step={0.5}
                      value={style.countdownGapSec}
                      onChange={(e) => update('countdownGapSec', Number(e.target.value))}
                    />
                  </div>
                  <label className="field-row" style={{ cursor: 'pointer' }}>
                    <span className="field-label">
                      Jauge de souffle (notes &ge; 0.8s)
                      <span className="field-hint">Indique de tenir la note</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={style.showDurationBar}
                      onChange={(e) => update('showDurationBar', e.target.checked)}
                    />
                  </label>
                  <label className="field-row" style={{ cursor: 'pointer' }}>
                    <span className="field-label">
                      Badges d’interprétation
                      <span className="field-hint">🔥 Fort, 🌙 Doux, 〰️ Tenue</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={style.showIntentBadges}
                      onChange={(e) => update('showIntentBadges', e.target.checked)}
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Accordion 4: Typography & Background */}
            <div className="accordion-item">
              <button
                type="button"
                className="accordion-header"
                onClick={() => toggleSection('typo')}
              >
                <span>4. Typographie, Transparence &amp; TV</span>
                {openSection === 'typo' ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {openSection === 'typo' && (
                <div className="accordion-body">
                  <div className="field-row">
                    <span className="field-label">Police</span>
                    <select
                      className="select"
                      style={{ width: 165 }}
                      value={style.fontFamily}
                      onChange={(e) => update('fontFamily', e.target.value)}
                    >
                      {FONT_OPTIONS.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field-row">
                    <span className="field-label">Taille ({style.fontSize}px)</span>
                    <input
                      type="range"
                      min={28}
                      max={74}
                      value={style.fontSize}
                      onChange={(e) => update('fontSize', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">Espacement ({style.letterSpacing}px)</span>
                    <input
                      type="range"
                      min={-1}
                      max={6}
                      step={0.5}
                      value={style.letterSpacing}
                      onChange={(e) => update('letterSpacing', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">Contour ({style.strokeWidth}px) &amp; Lueur</span>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        type="color"
                        title="Couleur du contour"
                        value={style.strokeColor}
                        onChange={(e) => update('strokeColor', e.target.value)}
                      />
                      <input
                        type="color"
                        title="Couleur de lueur"
                        value={style.glowColor}
                        onChange={(e) => update('glowColor', e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="field-row">
                    <span className="field-label">Épaisseur contour ({style.strokeWidth}px)</span>
                    <input
                      type="range"
                      min={0}
                      max={12}
                      value={style.strokeWidth}
                      onChange={(e) => update('strokeWidth', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">Intensité lueur ({style.glowIntensity})</span>
                    <input
                      type="range"
                      min={0}
                      max={32}
                      value={style.glowIntensity}
                      onChange={(e) => update('glowIntensity', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      Cartouche texte ({Math.round(style.boxBgOpacity * 100)}%)
                    </span>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        type="color"
                        value={style.boxBgColor}
                        onChange={(e) => update('boxBgColor', e.target.value)}
                      />
                      <input
                        type="range"
                        style={{ width: 95 }}
                        min={0}
                        max={0.9}
                        step={0.05}
                        value={style.boxBgOpacity}
                        onChange={(e) => update('boxBgOpacity', Number(e.target.value))}
                      />
                    </div>
                  </div>
                  <div className="field-row">
                    <span className="field-label">
                      Voile sombre fond ({Math.round(style.bgDimOpacity * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={0.85}
                      step={0.05}
                      value={style.bgDimOpacity}
                      onChange={(e) => update('bgDimOpacity', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">Flou fond ({style.bgBlurPx}px)</span>
                    <input
                      type="range"
                      min={0}
                      max={16}
                      value={style.bgBlurPx}
                      onChange={(e) => update('bgBlurPx', Number(e.target.value))}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label">Hauteur verticale ({style.verticalPositionPct}%)</span>
                    <input
                      type="range"
                      min={22}
                      max={86}
                      value={style.verticalPositionPct}
                      onChange={(e) => update('verticalPositionPct', Number(e.target.value))}
                    />
                  </div>
                  <label className="field-row" style={{ cursor: 'pointer' }}>
                    <span className="field-label">Afficher grille Safe Area TV</span>
                    <input
                      type="checkbox"
                      checked={style.showSafeArea}
                      onChange={(e) => update('showSafeArea', e.target.checked)}
                    />
                  </label>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

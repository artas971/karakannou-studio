import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  History,
  Palette,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { STYLE_PRESETS } from '../presets/stylePresets';
import {
  autoFixOverlaps,
  diagnoseProject,
  exportProjectJson,
  parseImportedProjectJson,
  shiftProjectTiming,
} from '../storage/db';
import type { KaraokeProject, ProjectStatus } from '../types/karaoke';
import { uid } from '../utils/demoGenerator';
import { triggerDownload } from '../utils/exporter';

interface LibraryMaintenanceProps {
  projects: KaraokeProject[];
  onOpenInEditor: (projectId: string) => void;
  onCreateProject: () => void;
  onSaveProject: (project: KaraokeProject) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
}

export const LibraryMaintenance: React.FC<LibraryMaintenanceProps> = ({
  projects,
  onOpenInEditor,
  onCreateProject,
  onSaveProject,
  onDeleteProject,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ProjectStatus>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchPresetId, setBatchPresetId] = useState<string>(STYLE_PRESETS[0].id);
  const [maintenanceTargetId, setMaintenanceTargetId] = useState<string | null>(null);
  const [newNoteMsg, setNewNoteMsg] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) || p.artist.toLowerCase().includes(q)
      );
    });
  }, [projects, search, statusFilter]);

  const maintenanceProject = projects.find((p) => p.id === maintenanceTargetId) ?? null;
  const maintenanceDiag = useMemo(
    () => (maintenanceProject ? diagnoseProject(maintenanceProject) : null),
    [maintenanceProject],
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const applyBatchPreset = async () => {
    const preset = STYLE_PRESETS.find((pr) => pr.id === batchPresetId);
    if (!preset) return;
    for (const id of selectedIds) {
      const target = projects.find((p) => p.id === id);
      if (target) {
        await onSaveProject({
          ...target,
          style: { ...preset.style },
        });
      }
    }
    setSelectedIds([]);
  };

  const handleImportKproj = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const raw = await file.text();
    const parsed = parseImportedProjectJson(raw);
    if (parsed) {
      await onSaveProject({ ...parsed, id: uid('proj') });
    }
  };

  return (
    <div className="page-container">
      {/* Top Action Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
          marginBottom: 18,
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>
            Bibliothèque &amp; Centre de Maintenance
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#94a3b8' }}>
            Contrôlez la santé du timing, gérez vos tickets de retouche, restaurez d’anciennes
            versions et harmonisez vos thèmes en lot.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <label className="btn">
            <Upload size={14} /> Importer .kproj
            <input
              type="file"
              accept=".kproj,.json"
              style={{ display: 'none' }}
              onChange={handleImportKproj}
            />
          </label>
          <button type="button" className="btn btn-primary" onClick={onCreateProject}>
            <Plus size={15} /> Nouveau Karaoké
          </button>
        </div>
      </div>

      {/* Filters & Search */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          marginBottom: 16,
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(
            [
              { id: 'all', label: `Tous (${projects.length})` },
              {
                id: 'ready',
                label: `⭐ Prêts (${projects.filter((p) => p.status === 'ready').length})`,
              },
              {
                id: 'needs-fix',
                label: `⚠️ À améliorer (${projects.filter((p) => p.status === 'needs-fix').length})`,
              },
              {
                id: 'draft',
                label: `📝 Brouillons (${projects.filter((p) => p.status === 'draft').length})`,
              },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`btn btn-sm ${statusFilter === f.id ? 'btn-cyan' : ''}`}
              onClick={() => setStatusFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div style={{ position: 'relative', width: 260 }}>
          <Search
            size={14}
            style={{ position: 'absolute', left: 10, top: 10, color: '#64748b' }}
          />
          <input
            className="input"
            style={{ paddingLeft: 32 }}
            placeholder="Rechercher titre ou artiste..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Batch Style Toolbar */}
      {selectedIds.length > 0 && (
        <div
          className="card"
          style={{
            marginBottom: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            borderColor: 'rgba(168, 85, 247, 0.5)',
            background: 'rgba(168, 85, 247, 0.12)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <Palette size={16} color="#e879f9" />
            <strong>{selectedIds.length} karaoké(s) sélectionné(s)</strong>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <select
              className="select"
              style={{ width: 220 }}
              value={batchPresetId}
              onChange={(e) => setBatchPresetId(e.target.value)}
            >
              {STYLE_PRESETS.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  Thème : {pr.name}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-primary btn-sm" onClick={applyBatchPreset}>
              Appliquer le thème à la sélection
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setSelectedIds([])}>
              Annuler
            </button>
          </div>
        </div>
      )}

      {/* Cards Grid */}
      <div className="library-grid">
        {filtered.map((p) => {
          const diag = diagnoseProject(p);
          const isChecked = selectedIds.includes(p.id);
          const badgeClass =
            p.status === 'ready'
              ? 'badge-ready'
              : p.status === 'needs-fix'
                ? 'badge-fix'
                : 'badge-draft';

          return (
            <div
              key={p.id}
              className="card"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                borderColor: isChecked ? '#a855f7' : undefined,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleSelect(p.id)}
                  />
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>{p.title}</div>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>
                      {p.artist} • {p.durationSec.toFixed(0)}s • {p.lines.length} lignes
                    </div>
                  </div>
                </label>

                <span className={`badge ${badgeClass}`}>
                  {p.status === 'ready'
                    ? '⭐ Prêt'
                    : p.status === 'needs-fix'
                      ? '⚠️ À améliorer'
                      : '📝 Brouillon'}
                </span>
              </div>

              {/* Health bar */}
              <div
                style={{
                  background: 'rgba(7, 11, 20, 0.7)',
                  padding: '8px 10px',
                  borderRadius: 9,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {diag.score >= 85 ? (
                    <CheckCircle2 size={14} color="#34d399" />
                  ) : (
                    <AlertTriangle size={14} color="#fbbf24" />
                  )}
                  <span>
                    Santé timing : <strong>{diag.score}%</strong>
                  </span>
                </div>
                <span style={{ color: '#94a3b8', fontSize: 11 }}>
                  {diag.openNotesCount} ticket(s) • {p.revisions.length} version(s)
                </span>
              </div>

              {/* Actions */}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => onOpenInEditor(p.id)}
                >
                  <Edit3 size={13} /> Modifier dans Studio
                </button>
                <button
                  type="button"
                  className="btn btn-cyan btn-sm"
                  onClick={() => setMaintenanceTargetId(p.id)}
                >
                  <Wrench size={13} /> Maintenance
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-icon"
                  title="Exporter fichier éditable .kproj"
                  onClick={() =>
                    triggerDownload(
                      new Blob([exportProjectJson(p)], { type: 'application/json' }),
                      `${p.title.toLowerCase().replace(/[^a-z0-9]+/gi, '-')}.kproj`,
                    )
                  }
                >
                  <Download size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-icon"
                  title="Dupliquer"
                  onClick={() =>
                    void onSaveProject({
                      ...p,
                      id: uid('proj'),
                      title: `${p.title} (Copie)`,
                      createdAt: new Date().toISOString(),
                    })
                  }
                >
                  <Copy size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm btn-icon"
                  title="Supprimer"
                  onClick={() => void onDeleteProject(p.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Maintenance & Versioning Modal */}
      {maintenanceProject && maintenanceDiag && (
        <div className="modal-backdrop" onClick={() => setMaintenanceTargetId(null)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 14,
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: 18 }}>
                  Maintenance — {maintenanceProject.title}
                </h2>
                <div style={{ fontSize: 12, color: '#94a3b8' }}>
                  Score de santé : <strong>{maintenanceDiag.score}%</strong>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setMaintenanceTargetId(null)}
              >
                Fermer
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              {/* Express Fixes & Diagnostics */}
              <div className="card">
                <div className="section-label">Actions Rapides &amp; Diagnostic</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                  <button
                    type="button"
                    className="btn btn-cyan btn-sm"
                    onClick={() => void onSaveProject(autoFixOverlaps(maintenanceProject))}
                  >
                    <SlidersHorizontal size={13} /> Auto-réparer chevauchements
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      void onSaveProject(shiftProjectTiming(maintenanceProject, -150))
                    }
                  >
                    Décaler -150ms
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      void onSaveProject(shiftProjectTiming(maintenanceProject, 150))
                    }
                  >
                    Décaler +150ms
                  </button>
                </div>

                {maintenanceDiag.issues.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#34d399' }}>
                    Aucune anomalie structurelle détectée.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {maintenanceDiag.issues.map((iss, i) => (
                      <div
                        key={i}
                        style={{
                          fontSize: 11.5,
                          padding: '6px 8px',
                          borderRadius: 7,
                          background: 'rgba(7,11,20,0.6)',
                          color: '#fde68a',
                        }}
                      >
                        • {iss.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Revisions / Version History */}
              <div className="card">
                <div className="section-label">
                  <History size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  Historique des Versions ({maintenanceProject.revisions.length})
                </div>
                {maintenanceProject.revisions.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    Aucune version enregistrée. Créez des snapshots depuis l’onglet Santé de
                    l’éditeur.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {maintenanceProject.revisions.map((rev) => (
                      <div
                        key={rev.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 8px',
                          borderRadius: 7,
                          background: 'rgba(7,11,20,0.6)',
                          fontSize: 12,
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 600 }}>{rev.label}</div>
                          <div style={{ fontSize: 10.5, color: '#64748b' }}>
                            {new Date(rev.createdAt).toLocaleString('fr-FR')}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            void onSaveProject({
                              ...maintenanceProject,
                              lines: rev.linesSnapshot,
                              style: rev.styleSnapshot,
                            })
                          }
                        >
                          <RotateCcw size={12} /> Restaurer
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Maintenance Notes */}
            <div className="card" style={{ marginTop: 14 }}>
              <div className="section-label">Tickets d’Amélioration</div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <input
                  className="input"
                  placeholder="Ajouter une tâche de maintenance (ex : Couper le silence de fin)..."
                  value={newNoteMsg}
                  onChange={(e) => setNewNoteMsg(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    if (!newNoteMsg.trim()) return;
                    void onSaveProject({
                      ...maintenanceProject,
                      status: 'needs-fix',
                      notes: [
                        {
                          id: uid('note'),
                          createdAt: new Date().toISOString(),
                          message: newNoteMsg.trim(),
                          resolved: false,
                        },
                        ...maintenanceProject.notes,
                      ],
                    });
                    setNewNoteMsg('');
                  }}
                >
                  Ajouter
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {maintenanceProject.notes.map((note) => (
                  <div
                    key={note.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '7px 10px',
                      borderRadius: 8,
                      background: 'rgba(7,11,20,0.65)',
                      fontSize: 12.5,
                      opacity: note.resolved ? 0.5 : 1,
                    }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={note.resolved}
                        onChange={(e) => {
                          const nextNotes = maintenanceProject.notes.map((item) =>
                            item.id === note.id
                              ? { ...item, resolved: e.target.checked }
                              : item,
                          );
                          const hasOpen = nextNotes.some((item) => !item.resolved);
                          void onSaveProject({
                            ...maintenanceProject,
                            notes: nextNotes,
                            status: hasOpen ? 'needs-fix' : 'ready',
                          });
                        }}
                      />
                      <span>
                        {note.timestampSec !== undefined && (
                          <strong style={{ color: '#38bdf8' }}>[{note.timestampSec}s] </strong>
                        )}
                        {note.message}
                      </span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm btn-icon"
                      onClick={() =>
                        void onSaveProject({
                          ...maintenanceProject,
                          notes: maintenanceProject.notes.filter((item) => item.id !== note.id),
                        })
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

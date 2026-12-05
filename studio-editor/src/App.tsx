import React, { useEffect, useState } from 'react';
import { ArrowLeft, FolderKanban, ListMusic, Mic2, Shield, Wand2 } from 'lucide-react';
import { LibraryMaintenance } from './components/LibraryMaintenance';
import { PlaylistManager } from './components/PlaylistManager';
import { StudioEditor } from './components/StudioEditor';
import { DEFAULT_STYLE } from './presets/stylePresets';
import {
  deletePlaylist,
  deleteProject,
  getAllPlaylists,
  getAllProjects,
  savePlaylist,
  saveProject,
} from './storage/db';
import type { KaraokePlaylist, KaraokeProject } from './types/karaoke';
import { parseRawLyricsToLines, seedDemoDataIfEmpty, uid } from './utils/demoGenerator';
import { getStudioHost } from './utils/studioHost';

type ActiveTab = 'studio' | 'library' | 'playlists';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ActiveTab>('studio');
  const [projects, setProjects] = useState<KaraokeProject[]>([]);
  const [playlists, setPlaylists] = useState<KaraokePlaylist[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    const bootstrap = async () => {
      let existingProjects = await getAllProjects();
      let existingPlaylists = await getAllPlaylists();

      if (existingProjects.length === 0) {
        const seeded = await seedDemoDataIfEmpty();
        for (const p of seeded.projects) {
          await saveProject(p);
        }
        for (const pl of seeded.playlists) {
          await savePlaylist(pl);
        }
        existingProjects = seeded.projects;
        existingPlaylists = seeded.playlists;
      }

      if (!mounted) return;
      setProjects(existingProjects);
      setPlaylists(existingPlaylists);
      setActiveProjectId(existingProjects[0]?.id ?? null);
      setLoading(false);
    };

    void bootstrap();
    return () => {
      mounted = false;
    };
  }, []);

  const handleSaveProject = async (proj: KaraokeProject) => {
    const updated = { ...proj, updatedAt: new Date().toISOString() };
    await saveProject(updated);
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      if (exists) {
        return prev.map((p) => (p.id === updated.id ? updated : p));
      }
      return [updated, ...prev];
    });
  };

  const handleDeleteProject = async (id: string) => {
    await deleteProject(id);
    setProjects((prev) => {
      const remaining = prev.filter((p) => p.id !== id);
      if (activeProjectId === id) {
        setActiveProjectId(remaining[0]?.id ?? null);
      }
      return remaining;
    });
  };

  const handleCreateProject = async () => {
    const now = new Date().toISOString();
    const newProj: KaraokeProject = {
      id: uid('proj'),
      title: 'Nouveau Karaoké',
      artist: 'Mon Bar / KJ',
      createdAt: now,
      updatedAt: now,
      durationSec: 30,
      mediaType: 'audio-images',
      slides: [],
      lines: parseRawLyricsToLines(
        'Importez un clip ou un audio à gauche\nPuis calez vos paroles avec Tap-to-Sync',
        2.0,
        0.55,
      ),
      style: { ...DEFAULT_STYLE },
      status: 'draft',
      notes: [],
      revisions: [],
    };
    await handleSaveProject(newProj);
    setActiveProjectId(newProj.id);
    setActiveTab('studio');
  };

  const handleSavePlaylist = async (pl: KaraokePlaylist) => {
    await savePlaylist(pl);
    setPlaylists((prev) => {
      const exists = prev.some((item) => item.id === pl.id);
      if (exists) return prev.map((item) => (item.id === pl.id ? pl : item));
      return [pl, ...prev];
    });
  };

  const handleDeletePlaylist = async (id: string) => {
    await deletePlaylist(id);
    setPlaylists((prev) => prev.filter((p) => p.id !== id));
  };

  const handleFlagMaintenanceNote = async (
    projectId: string,
    timestampSec: number,
    message: string,
  ) => {
    const target = projects.find((p) => p.id === projectId);
    if (!target) return;
    await handleSaveProject({
      ...target,
      status: 'needs-fix',
      notes: [
        {
          id: uid('note'),
          createdAt: new Date().toISOString(),
          timestampSec,
          message,
          resolved: false,
        },
        ...target.notes,
      ],
    });
  };

  const host = getStudioHost();
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null;

  return (
    <div className="app-shell">
      <header className="top-nav">
        <div className="brand">
          <div className="brand-logo">
            <Mic2 size={20} />
          </div>
          <div>
            <div className="brand-title">KarakAnnou Studio</div>
            <div className="brand-sub">Éditeur Karaoké, Maintenance &amp; Playlists</div>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Navigation principale">
          <button
            type="button"
            className={`nav-tab ${activeTab === 'studio' ? 'active' : ''}`}
            onClick={() => setActiveTab('studio')}
          >
            <Wand2 size={15} /> Studio de Création
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === 'library' ? 'active' : ''}`}
            onClick={() => setActiveTab('library')}
          >
            <FolderKanban size={15} /> Bibliothèque &amp; Maintenance ({projects.length})
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === 'playlists' ? 'active' : ''}`}
            onClick={() => setActiveTab('playlists')}
          >
            <ListMusic size={15} /> Playlists &amp; Live ({playlists.length})
          </button>
        </nav>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {host.embedded && (
            <a href={host.returnUrl} className="btn btn-sm" style={{ textDecoration: 'none' }}>
              <ArrowLeft size={14} /> KarakAnnou
            </a>
          )}
          {host.embedded && host.isAdmin && (
            <a href={host.adminUrl} className="btn btn-sm" style={{ textDecoration: 'none' }}>
              <Shield size={14} /> Admin
            </a>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={handleCreateProject}>
            + Nouveau Karaoké
          </button>
        </div>
      </header>

      <main className="main-content">
        {loading ? (
          <div style={{ display: 'grid', placeItems: 'center', height: '100%', color: '#94a3b8' }}>
            Chargement du studio local...
          </div>
        ) : activeTab === 'studio' && activeProject ? (
          <StudioEditor project={activeProject} onSaveProject={handleSaveProject} />
        ) : activeTab === 'library' ? (
          <LibraryMaintenance
            projects={projects}
            onOpenInEditor={(id) => {
              setActiveProjectId(id);
              setActiveTab('studio');
            }}
            onCreateProject={() => void handleCreateProject()}
            onSaveProject={handleSaveProject}
            onDeleteProject={handleDeleteProject}
          />
        ) : (
          <PlaylistManager
            playlists={playlists}
            projects={projects}
            onSavePlaylist={handleSavePlaylist}
            onDeletePlaylist={handleDeletePlaylist}
            onFlagMaintenanceNote={handleFlagMaintenanceNote}
          />
        )}
      </main>
    </div>
  );
};

export default App;

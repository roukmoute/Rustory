import { useEffect, useRef, useState } from "react";

import { appDataDir } from "@tauri-apps/api/path";

import { Button, Icon } from "../../shared/ui";

export function LibraryLocation() {
  const [open, setOpen] = useState(false);

  return (
    <details
      className="settings-route__disclosure"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="settings-route__disclosure-icon" aria-hidden="true">
          <Icon name="folder" />
        </span>
        <span className="settings-route__summary-copy">
          <span className="settings-route__summary-title">
            Emplacement de la bibliothèque
          </span>
          <span className="settings-route__summary-description">
            Retrouve tes histoires, tes brouillons et leurs médias sur cet ordinateur.
          </span>
        </span>
        <Icon name="chevron-down" className="settings-route__chevron" />
      </summary>
      {open && <DirectoryPath />}
    </details>
  );
}

function DirectoryPath() {
  const [directory, setDirectory] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<
    "idle" | "copying" | "copied" | "failed"
  >("idle");
  const pathRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // Use the same per-user directory as the database, including redirected profiles.
    let active = true;
    void appDataDir().then(
      (path) => {
        if (active) setDirectory(path);
      },
      () => {
        if (active) setDirectory("");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  if (!directory) {
    return (
      <div className="settings-route__location">
        <p role="status">
          {directory === null
            ? "Recherche du dossier…"
            : "Impossible d’afficher le dossier. Rouvre cette rubrique pour réessayer."}
        </p>
      </div>
    );
  }

  async function copyPath(path: string) {
    setCopyState("copying");
    try {
      await navigator.clipboard.writeText(path);
      setCopyState("copied");
    } catch {
      if (pathRef.current) {
        window.getSelection()?.selectAllChildren(pathRef.current);
      }
      setCopyState("failed");
    }
  }

  return (
    <div className="settings-route__location">
      <div className="settings-route__path">
        <code ref={pathRef} dir="ltr">{directory}</code>
        <Button
          variant="secondary"
          aria-disabled={copyState === "copying"}
          onClick={() => void copyPath(directory)}
        >
          Copier le chemin
        </Button>
      </div>
      <p role="status">
        {copyState === "copied" && "Chemin copié."}
        {copyState === "failed" &&
          "Copie le chemin manuellement avec le clavier ou le menu contextuel."}
      </p>
      <p>
        Pour sauvegarder toute ta bibliothèque, ferme Rustory puis copie ce
        dossier en entier.
      </p>
    </div>
  );
}

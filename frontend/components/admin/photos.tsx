"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { sized } from "./ui";

export interface Photo { id: string; url: string; caption?: string }

// Photos big enough to judge: any of them opens over the page, and the arrow keys go through them
function Viewer({ photos, start, onClose }: { photos: Photo[]; start: number; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [at, setAt] = useState(start);
  const p = photos[at]!;
  const step = (by: number) => setAt((i) => (i + by + photos.length) % photos.length);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      className="viewer"
      aria-label="Photo"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") step(1);
        if (e.key === "ArrowLeft") step(-1);
      }}
    >
      <img src={sized(p.url, 1600)} alt={p.caption || `Photo ${at + 1}`} />
      <div className="viewer-bar">
        <span className="grow">
          {p.caption || <span className="muted">No caption</span>}
        </span>
        <span className="muted num">
          {at + 1} of {photos.length}
        </span>
        {photos.length > 1 && (
          <>
            <button type="button" className="icon-button" onClick={() => step(-1)} aria-label="Previous photo">
              <Icon name="left" />
            </button>
            <button type="button" className="icon-button" onClick={() => step(1)} aria-label="Next photo">
              <Icon name="right" />
            </button>
          </>
        )}
        <button type="button" className="icon-button" onClick={() => ref.current?.close()} aria-label="Close">
          <Icon name="x" />
        </button>
      </div>
    </dialog>
  );
}

export function Photos({ photos, big, mark }: { photos: Photo[]; big?: boolean; mark?: (p: Photo) => ReactNode }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!photos.length) return <p className="muted">No photos.</p>;
  return (
    <>
      <div className={big ? "photos big" : "photos"}>
        {photos.map((p, i) => (
          <button type="button" key={p.id} onClick={() => setOpen(i)} aria-label={`Open photo ${i + 1}${p.caption ? `: ${p.caption}` : ""}`}>
            <img src={sized(p.url, big && i === 0 ? 800 : 280)} alt="" loading="lazy" />
            {mark?.(p)}
          </button>
        ))}
      </div>
      {open !== null && <Viewer photos={photos} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

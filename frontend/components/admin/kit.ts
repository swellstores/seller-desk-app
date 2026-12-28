"use client";

import { configure } from "@swell/swell-ui";

// The Swell UI kit dressed like the dashboard around these pages: first from the preset Swell serves on every app's own
// address (/.swell/ui/v1/dashboard.js, whose colors dashboard.css gives the pages' own markup), then from the dashboard
// itself, which sends its theme when the page loads and whenever it changes.
type Look = Parameters<typeof configure>[0];
const root = () => document.documentElement;
let look: Look = {};

function dress(scheme: "light" | "dark", next?: Look) {
  if (next) look = next;
  root().dataset.theme = scheme;
  configure({ ...look, theme: scheme });
}

const schemeNow = () => (root().dataset.theme === "dark" ? "dark" : "light");

export async function dressed(): Promise<void> {
  // read from the page (app/layout.tsx), since the build looks for a file behind any address written here
  const preset = document.querySelector<HTMLLinkElement>("#swell-look")?.href ?? "";
  const slow = new Promise<null>((done) => setTimeout(() => done(null), 2000));
  const served = await Promise.race([import(/* @vite-ignore */ preset).then((m) => m.default as Look, () => null), slow]);
  dress(schemeNow(), served ?? { field: { label: { position: "above" } } });
  if (window.parent === window) return;
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.data?.type !== "swell:theme") return;
    const { scheme, ui } = event.data as { scheme?: string; ui?: { config?: Look; tokens?: Record<string, string> } };
    // a theme of its own (the dashboard has several) brings its own colors
    for (const [name, value] of Object.entries(ui?.tokens ?? {})) if (typeof value === "string") root().style.setProperty(`--swell-dashboard-${name}`, value);
    dress(scheme === "dark" ? "dark" : "light", ui?.config);
  });
  window.parent.postMessage({ type: "swell:theme:get" }, "*");
}

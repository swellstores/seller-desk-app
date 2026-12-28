"use client";

import dynamic from "next/dynamic";

const NAV = ["Overview", "Applications", "Listings", "Sellers", "Orders", "Payments", "Refunds", "Disputes"];

// Swell UI draws in the browser only, so the pages load there. The server sends their frame, which stays in place.
const App = dynamic(
  async () => {
    const [app] = await Promise.all([import("./app"), import("./kit").then((m) => m.dressed())]);
    return app;
  },
  {
    ssr: false,
    loading: () => (
      <div aria-busy="true">
        <div className="nav" aria-hidden="true">
          {NAV.map((n) => (
            <a key={n}>{n}</a>
          ))}
        </div>
        <main className="page" />
      </div>
    ),
  },
);

export default function ClientApp() {
  return <App />;
}

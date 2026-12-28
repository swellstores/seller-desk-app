import { notFound } from "next/navigation";
import ClientApp from "@/components/admin/loader";

const LISTS = new Set(["applications", "listings", "sellers", "orders", "payments", "refunds", "disputes"]);
const RECORDS = new Set(["sellers", "orders"]);

// Every page of the store's side is this one: moving between them loads only data (components/admin/app.tsx). What the
// page needs first is asked for right away, before its code has loaded.
const EARLY = `(function(){var p=location.pathname.split("/").filter(Boolean),q=new URLSearchParams(location.search),x={};q.delete("id");q=q.toString();
["/session",p.length?"/"+p.join("/")+(p.length<2&&q?"?"+q:""):"/overview"].forEach(function(a){x[a]=fetch("/app-api/admin"+a,{headers:{accept:"application/json"},credentials:"same-origin"});x[a].catch(function(){})});window.__early=x})()`;

export default async function Page({ params }: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await params;
  const [section, id] = path;
  if (path.length > 2 || (section && !(id ? RECORDS : LISTS).has(section))) notFound();
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: EARLY }} />
      <ClientApp />
    </>
  );
}

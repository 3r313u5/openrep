import { me } from "@/lib/server/api";
import { json } from "@/lib/server/http";
import { route } from "@/lib/server/route";

export const dynamic = "force-dynamic";
// Sin backend la interfaz sigue en modo demo local.
export const GET = route(me, () => json({ backendConfigured: false, user: null }));

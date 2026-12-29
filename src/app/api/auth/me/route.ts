import { me } from "../../../../lib/server/api.ts";
import { json } from "../../../../lib/server/http.ts";
import { route } from "../../../../lib/server/route.ts";

export const dynamic = "force-dynamic";
// Sin backend la interfaz sigue en modo demo local.
export const GET = route(me, () => json({ backendConfigured: false, user: null }));

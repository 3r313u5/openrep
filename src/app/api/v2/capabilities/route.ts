import { CLIENT_PROTOCOL, json } from "../../../../lib/server/http.ts";

export const dynamic = "force-dynamic";
// Pública incluso sin backend. No se resuelve la sesión ni se consulta el perfil.
export function GET() {
  return json({ minClient: CLIENT_PROTOCOL, methodEnabled: false });
}

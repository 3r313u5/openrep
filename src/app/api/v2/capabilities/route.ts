import { CLIENT_PROTOCOL, json } from "../../../../lib/server/http.ts";
import { methodRead } from "../../../../lib/server/method-api.ts";
import { route } from "../../../../lib/server/route.ts";

export const dynamic = "force-dynamic";
const privateCapabilities = route(methodRead("capabilities"));

export async function GET(request: Request) {
  if (request.headers.has("x-openrep-user")) return privateCapabilities(request, { params: Promise.resolve({}) });
  // Sonda pública incluso sin backend. La cookie por sí sola no selecciona una cuenta.
  return json({ minClient: CLIENT_PROTOCOL, methodEnabled: false });
}

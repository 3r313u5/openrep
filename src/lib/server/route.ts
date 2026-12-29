// Adaptador entre los manejadores de api.ts y los Route Handlers de Next.
import { dispatch } from "./api.ts";
import type { Handler, Params } from "./api.ts";
import { getAppContext } from "./context.ts";

type RouteContext = { params: Promise<Params> };
export function route(handler: Handler, whenUnconfigured?: () => Response) {
  return (request: Request, context: RouteContext): Promise<Response> =>
    dispatch(getAppContext, handler, request, context.params, whenUnconfigured);
}

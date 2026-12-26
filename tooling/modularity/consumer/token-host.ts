// A minimal host of a project that installed the core and the HTTP layer from npm, and no
// authentication backend: the admin token decides, through the same port Better Auth would fill.
import { PluginManager } from "@neotamia/ntplatform-core";
import { RequestAbilities, createHttpApp, makePluginRoutes } from "@neotamia/ntplatform-http";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Context, Layer, ManagedRuntime } from "effect";

const token = "modularity-admin-token";
const routes = makePluginRoutes();
const runtime = ManagedRuntime.make(
  Layer.merge(PluginManager.layer({ services: Context.make(Http, routes.http) }), RequestAbilities.bearerToken(token))
);
const app = createHttpApp({ runtime, routes, log: () => {} });
const me = (headers: Record<string, string>) =>
  app.handle(new Request("http://localhost/api/v1/me", { headers })).then(response => response.json());

const admin = JSON.stringify(await me({ authorization: `Bearer ${token}` }));
const anonymous = JSON.stringify(await me({}));
await runtime.dispose();
if (admin !== '{"principal":null,"rules":[{"action":"manage","subject":"all"}]}') throw new Error(`admin: ${admin}`);
if (anonymous !== '{"principal":null,"rules":[]}') throw new Error(`anonymous: ${anonymous}`);
console.info("modularity consumer: the admin token serves the platform API");

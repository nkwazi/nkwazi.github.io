export interface Env {
  DB: D1Database;
  ORIGIN: string;
  AUTH_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
}

export type Role = 'read' | 'admin';

export interface User {
  id: string;
  name: string;
  isAdmin: boolean;
  grants: Record<string, Role>;
}

export interface RouteContext {
  req: Request;
  env: Env;
  url: URL;
  /** null when a script called with the tool's key. */
  user: User | null;
  role: Role;
}

export interface ModuleRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path under /api/m/<module id>, for example "/transactions". */
  path: string;
  /** Lowest role that may call it. The router checks this before the handler runs. */
  role: Role;
  /** Also accept the tool's script key. */
  key?: true;
  handler(ctx: RouteContext): Promise<Response>;
}

/** A tool. Add one to src/modules/index.ts and it gets a page, an API and roles. */
export interface ToolModule {
  id: string;
  title: string;
  description: string;
  /** Script in public/assets that draws the page. */
  script: string;
  /** HTML inside <main>. It must hold no private data beyond what a reader may see. */
  page(role: Role): string;
  routes: ModuleRoute[];
}

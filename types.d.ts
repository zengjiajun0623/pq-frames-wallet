declare module '*.wasm' { const bytes: Uint8Array; export default bytes; }
declare module 'cloudflare:workers' {
  export class DurableObject<Env> {
    env: Env;
    ctx: { storage: import('./welcome/till.ts').Store & { setAlarm(at: number): Promise<void> } };
    constructor(ctx: unknown, env: Env);
  }
}

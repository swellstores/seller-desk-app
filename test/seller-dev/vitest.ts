// The one thing the fakes use from vitest, outside a test run
export const vi = { spyOn: (on: any, name: string) => ({ mockImplementation: (f: unknown) => { on[name] = f; } }), fn: (f?: unknown) => f };

// Standalone fake Docker for the startup deadline regression.
// Hold the control request open until cancellation, on every OS.
await new Promise((resolve) => setTimeout(resolve, 30_000));
export {};

import type { spawn } from "node:child_process";
export const VERSION: string;
export function modelUrls(name: string, env?: Record<string, string | undefined>, warn?: (msg: string) => void): string[];
export function redactUrls(msg: unknown): string;
export function bunzip(data: Buffer, opts?: { spawnImpl?: typeof spawn }): Promise<Buffer>;
export function download(
  urls?: string[],
  opts?: {
    fetchImpl?: typeof fetch;
    retryDelayMs?: number;
    expectedSha?: { model: string; tokens: string };
    log?: (msg: string) => void;
    warn?: (msg: string) => void;
  },
): Promise<Record<string, Buffer>>;
export function build(dist: string, cache: string, opts?: Parameters<typeof download>[1]): Promise<number>;

import dns from 'node:dns';
import net from 'node:net';
import path from 'node:path';
import dotenv from 'dotenv';

let initialized = false;

/**
 * Standardized server-side environment & network bootstrap:
 * 1. Configures IPv4-first DNS ordering and disables Happy Eyeballs 250ms IPv6 interleaving
 *    so Node `fetch` / `openai` SDK calls to Groq, OpenRouter, and YouTube never fail on unreachable IPv6 routes.
 * 2. Loads `.env.local` (highest priority) followed by `.env` without printing secret values.
 * 3. Bridges `VITE_YOUTUBE_API_KEY` -> `YOUTUBE_API_KEY` server-side if `YOUTUBE_API_KEY` is unset,
 *    keeping the existing 3-Way YouTube Pipeline (`video-discovery.ts`) working unmodified.
 */
export function loadServerEnv(cwd: string = process.cwd()): void {
  try {
    dns.setDefaultResultOrder('ipv4first');
    net.setDefaultAutoSelectFamily?.(false);
  } catch {
    // Ignore if unavailable in restricted runtimes
  }

  if (!initialized) {
    dotenv.config({
      path: [path.resolve(cwd, '.env.local'), path.resolve(cwd, '.env')],
      quiet: true,
    });
    initialized = true;
  }

  if (!process.env.YOUTUBE_API_KEY?.trim() && process.env.VITE_YOUTUBE_API_KEY?.trim()) {
    process.env.YOUTUBE_API_KEY = process.env.VITE_YOUTUBE_API_KEY.trim();
  }
}

loadServerEnv();

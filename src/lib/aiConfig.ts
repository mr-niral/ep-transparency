/**
 * Central AI configuration.
 *
 * ANTHROPIC_MODEL — set in Vercel environment variables.
 *   Defaults to Claude Haiku 4.5, which supports PDF documents and is ~10x cheaper
 *   than Sonnet for text and ~3.75x cheaper for PDFs.
 *   Override: ANTHROPIC_MODEL=claude-sonnet-4-6 if extraction quality is insufficient.
 *
 * MAX_AI_CALLS — safety cap for batch script runs (prebuild, extract-trustees).
 *   Default 100 for prebuild, 50 for extract-trustees. Override per-run with env var.
 */

export const ANTHROPIC_MODEL =
  process.env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5-20251001'

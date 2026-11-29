---
name: gemini-planner
description: >-
  Collaborate with Gemini Web (gemini.google.com) acting as the external architect
  and independent code reviewer while Antigravity executes code changes locally.
  Use when the user asks to execute a Gemini plan (.agents/plans/gemini-plan.md),
  hand off context to Gemini Web, or prepare a diff review after changes.
---

# Gemini Web Planner × Antigravity Executor

This skill defines the workflow between **Gemini Web** (`gemini.google.com`, read-only planner & reviewer) and **Antigravity** (local executor).

## 1. Executing a Saved Gemini Plan

When the user asks to execute the plan from Gemini Web:

1. Check `.agents/plans/` (default `.agents/plans/gemini-plan.md`) in the current workspace.
2. Read the plan carefully and verify referenced file paths and symbols against the actual workspace before making edits.
3. Implement the approved steps cleanly, preserving existing code style and tests.
4. Run relevant tests or build checks to verify the changes.
5. Do **not** blindly trust assumptions in the plan if local code reveals a mismatch — report discrepancies and adapt safely.

## 2. Preparing an Independent Review for Gemini Web

After completing implementation and running tests:

1. Summarize:
   - Modified files
   - Exact test/check commands run and their observed results
   - Any edge cases or open questions
2. Tell the user they can now click **"发送 git diff 供审查"** in the `Antigravity × Gemini` Chrome side panel (or ask Gemini Web via Connected Apps MCP `git_diff` / `git_status`) so Gemini Web performs an independent diff review.

## 3. Security Boundary

- Gemini Web only ever receives **read-only** workspace tools (`list_tree`, `read_file`, `search_code`, `git_status`, `git_diff`, `git_log`).
- Sensitive files (`.env`, private keys, credentials) are blocked by the bridge and must never be pasted manually into web chat.

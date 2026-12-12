# Wake Queue

Resumes sessions stopped by a usage limit one at a time, so they do not all restart together and use up the new window.

## How it works

A turn that fails with a usage limit puts the session in a queue with the reset time from the provider's notice. Two minutes after the reset, the session with the smallest context is sent a continue prompt. The next one follows after that turn ends and at least 10 minutes have passed.

Claude sessions above 200k context tokens are compacted before they are resumed. A large parent session is compacted before its subagents are woken and resumed after them. Hitting the limit again moves the rest of the group to the new reset time.

A session leaves the queue when you write to it, archive it, it is already working, or it is waiting for your answer.

## Setup

Requires Paseo 0.19.3 or later. No accounts, tokens or external tools. Do not combine it with another plugin that resumes sessions after a limit.

## Settings and limits

Settings cover turning it off, the minutes between sessions, the compaction threshold and the continue prompt. The screen offers wake now, skip and reordering.

Tested with Claude Code limit notices; other providers are untested. A notice without a reset time is listed but not sent automatically. After a daemon restart the queue continues once an agent starts a turn or the screen is opened.

The plugin makes no network requests, reads no credentials and starts no processes. It reads agent status, titles and context size through Paseo and stores the queue in its data folder on the daemon host.

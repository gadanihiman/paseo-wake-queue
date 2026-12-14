# Wake Queue

A [Paseo](https://paseo.sh) plugin that resumes sessions stopped by a usage limit **one at a time**, so they do not all restart at once and spend the new window in minutes.

![The Wake Queue screen with sample sessions](assets/queue.png)

## Why

When a subscription limit hits, every running agent stops together. Sending "continue" to all of them after the reset burns through the next window quickly, especially when some carry hundreds of thousands of tokens of context. Wake Queue spaces them out and shrinks the large ones first.

## What it does

- Notices a turn that failed with a usage limit and reads the reset time from the provider's notice.
- Two minutes after the reset, resumes the session with the smallest context.
- Resumes the next one after that turn ends and at least 10 minutes have passed. A turn still running after 30 minutes no longer blocks the queue.
- Compacts Claude sessions above 200k context tokens before resuming them. A large parent session is compacted before its subagents are woken, and resumed after them.
- If the limit is hit again, moves the rest of that group to the new reset time. It gives up on a session after three tries.
- Drops a session when you write to it, archive it, it is already working, or it is waiting for your answer.

The **Wake Queue** screen lists what is waiting, with *Wake now*, *Skip*, *Earlier* and *Later*. The gap, the compaction threshold and the continue prompt are in the plugin's settings.

## Install

Requires Paseo 0.19.3 or later with plugins enabled.

```bash
paseo plugin install github:gadanihiman/paseo-wake-queue
```

Do not run it together with another plugin that resumes sessions after a limit, such as Usage Auto Resume or Quota Relay: a session could be prompted twice.

## Limits

- Tested with Claude Code limit notices. Other providers are recognized only when their message is similar, and are **untested**.
- A notice without a reset time is listed but never sent automatically.
- Sessions are grouped by provider and reset time, which stands in for the account.
- Only sessions that stop while the plugin is running are queued.
- Runs started by a Paseo schedule are ignored, since the schedule starts a fresh one itself.
- A session's context size is known only if it was read while the session was open. Without it, the session is not compacted.
- After a daemon restart, the queue continues once any agent starts a turn or the Wake Queue screen is opened.

## Data

Everything stays on the daemon host. The plugin makes no network requests, reads no credentials and starts no processes. It reads agent status, titles and context size through Paseo, and stores the queue in `<PASEO_HOME>/plugin-data/wake-queue/state.json`. The only things it sends are the continue prompt and `/compact`, to your own sessions.

## Development

```bash
npm install
npm run typecheck
npm test
paseo plugin install "$PWD"
paseo plugin reload wake-queue
```

## License

[MIT](LICENSE)

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { emptyState, type State } from "./queue.ts";

export function statePath(): string {
  const home = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
  return join(home, "plugin-data", "wake-queue", "state.json");
}

export interface Store {
  /** Runs `change` on the current state and saves it. Calls never overlap. */
  update<Result>(change: (state: State) => Result | Promise<Result>): Promise<Result>;
}

export function createStore(path = statePath()): Store {
  let state: State | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  let saved = "";

  async function load(): Promise<State> {
    try {
      return { ...emptyState(), ...(JSON.parse(await readFile(path, "utf8")) as Partial<State>) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      throw error; // A damaged file must not silently become an empty queue.
    }
  }

  async function save(next: State): Promise<void> {
    const text = JSON.stringify(next);
    if (text === saved) return;
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(`${path}.tmp`, text, { mode: 0o600 });
    await rename(`${path}.tmp`, path);
    saved = text;
  }

  return {
    update(change) {
      const run = tail.then(async () => {
        state ??= await load();
        const result = await change(state);
        await save(state);
        return result;
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

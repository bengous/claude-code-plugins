import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOOK = join(import.meta.dir, "cloud-tools.sh");

const SETUP = ".github/factory/setup.sh";

const TOOLS = ".github/factory";

const REPOSITORY = join(import.meta.dir, "../..");

const SETUP_TEXT = "#!/usr/bin/env bash\necho setup\n";

/** A setup script that records its own revision, as setup.sh does once it ran. */
const RECORDING_SETUP = `#!/usr/bin/env bash
text=$(<"\${BASH_SOURCE[0]}")
printf '%s' "\${text}" | sha256sum | cut -d ' ' -f 1 >"$HOME/.cloud-env-setup.revision"
`;

/** Every program the hook starts but `mise`, so a test chooses whether the session has one. */
const PROGRAMS = [
  "bash",
  "sha256sum",
  "cut",
  "cat",
  "tail",
  "mkdir",
  "ln",
  "grep",
  "timeout",
] as const;

/** Records each call with its directory, fails `install` on demand, and answers `bin-paths` with the directory `installMise` fills. */
const FAKE_MISE = `printf '%s %s\\n' "$PWD" "$*" >>"$HOME/mise.calls"
case "$1" in
  install)
    if [[ -n \${FAKE_MISE_FAILS:-} ]]; then
      echo "bun@1.0.0: no lockfile URL for linux-x64"
      exit 1
    fi
    ;;
  bin-paths)
    echo "$HOME/installs/bun/bin"
    ;;
esac
`;

let root = "";

let home = "";

let project = "";

let bin = "";

/** A script as claude.ai runs it: its copy drops the file's final newline. */
const asClaudeAiHoldsIt = (text: string): string => text.replace(/\n+$/u, "");

/** The digest setup.sh records of itself on claude.ai. */
function revisionOf(text: string): string {
  return new Bun.CryptoHasher("sha256").update(asClaudeAiHoldsIt(text)).digest("hex");
}

/** Puts each program of this machine in the test's `bin`, the only directory on a script's `PATH`. */
function linkPrograms(programs: readonly string[]): void {
  for (const program of programs) {
    const path = Bun.which(program);

    if (path === null) throw new Error(`${program} is not on PATH`);

    symlinkSync(path, join(bin, program));
  }
}

/** Puts a bash script of the test's own in its `bin`, in place of the program of that name. */
function stub(name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/** A `mise` on the PATH, and the directory it names: one tool, and one file that is no program. */
function installMise(): void {
  const tools = join(home, "installs/bun/bin");

  stub("mise", FAKE_MISE);
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, "bun"), "#!/bin/sh\n");
  chmodSync(join(tools, "bun"), 0o755);
  writeFileSync(join(tools, "LICENSE"), "");
}

function calls(): string {
  const path = join(home, "mise.calls");

  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/** Runs a script with the test's `bin` as its whole `PATH` and the test's `home` as its HOME. */
async function runScript(script: string, env: Record<string, string | undefined>) {
  const proc = Bun.spawn([join(bin, "bash"), script], {
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: bin, HOME: home, ...env },
  });

  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);

  return { exitCode, stdout };
}

function runHook(env: Record<string, string | undefined> = {}) {
  return runScript(HOOK, { CLAUDE_PROJECT_DIR: project, CLAUDE_CODE_REMOTE: "true", ...env });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cloud-tools-hook-"));
  home = join(root, "home");
  project = join(root, "project");
  bin = join(root, "bin");

  mkdirSync(home);
  mkdirSync(bin);
  mkdirSync(join(project, ".github/factory"), { recursive: true });
  writeFileSync(join(project, SETUP), SETUP_TEXT);
  writeFileSync(join(project, TOOLS, "mise.toml"), '[tools]\nbun = "latest"\n');
  writeFileSync(join(home, ".cloud-env-setup.revision"), `${revisionOf(SETUP_TEXT)}\n`);

  linkPrograms(PROGRAMS);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function namesIn(path: string, line: RegExp): string[] {
  const text = readFileSync(join(REPOSITORY, path), "utf8");

  return [...text.matchAll(line)]
    .flatMap(([, name]) => (name === undefined ? [] : [name]))
    .toSorted();
}

/** The tools a mise config of the repository names: the keys of its `[tools]` table. */
function declaredTools(path: string): string[] {
  const config: { tools?: object } = Bun.TOML.parse(readFileSync(join(REPOSITORY, path), "utf8"));

  return Object.keys(config.tools ?? {}).toSorted();
}

/** The tools a mise lockfile of the repository holds: its `[[tools.name]]` tables. */
const lockedTools = (path: string): string[] => namesIn(path, /^\[\[tools\.([\w-]+)\]\]$/gmu);

describe("the cloud's tools", () => {
  test("are those of the root mise.toml but Claude Code, which the image ships", () => {
    expect(declaredTools(`${TOOLS}/mise.toml`)).toEqual(
      declaredTools("mise.toml").filter((tool) => tool !== "claude"),
    );
  });

  test("each have their entry in the lockfile a locked install reads", () => {
    expect(lockedTools(`${TOOLS}/mise.lock`)).toEqual(declaredTools(`${TOOLS}/mise.toml`));
  });
});

describe("cloud-tools.sh", () => {
  test("is the hook the factory installs, unchanged: an edit of either file runs one of the two tests", () => {
    expect(readFileSync(HOOK, "utf8")).toBe(
      readFileSync(join(REPOSITORY, "factory/templates/repo/.claude/hooks/cloud-tools.sh"), "utf8"),
    );
  });

  test("installs nothing in a repository that declares no tools", async () => {
    installMise();
    rmSync(join(project, TOOLS, "mise.toml"));

    expect(await runHook()).toEqual({ exitCode: 0, stdout: "" });
    expect(calls()).toBe("");
  });

  test("starts nothing outside a cloud session", async () => {
    installMise();

    const { exitCode, stdout } = await runHook({ CLAUDE_CODE_REMOTE: undefined });

    expect({ exitCode, stdout, calls: calls() }).toEqual({ exitCode: 0, stdout: "", calls: "" });
  });

  test("installs the declared tools, locked, and links their programs, with nothing to say", async () => {
    installMise();

    const { exitCode, stdout } = await runHook();

    expect({ exitCode, stdout }).toEqual({ exitCode: 0, stdout: "" });
    expect(calls()).toBe(
      `${join(project, TOOLS)} install --locked\n${join(project, TOOLS)} bin-paths\n`,
    );
    expect(realpathSync(join(home, ".local/bin/bun"))).toBe(
      realpathSync(join(home, "installs/bun/bin/bun")),
    );
    expect(existsSync(join(home, ".local/bin/LICENSE"))).toBe(false);
  });

  test("runs the clone's setup script when the environment's cache ran another one", async () => {
    installMise();
    writeFileSync(join(project, SETUP), RECORDING_SETUP);
    writeFileSync(join(home, ".cloud-env-setup.revision"), "0000\n");

    const { exitCode, stdout } = await runHook();

    expect(exitCode).toBe(0);
    expect(stdout).toContain(
      `cache ran another ${SETUP} than this clone's (ran: 0000), so this session ran the clone's`,
    );
    expect(readFileSync(join(home, ".cloud-env-setup.revision"), "utf8").trim()).toBe(
      revisionOf(RECORDING_SETUP),
    );
    expect(calls()).toContain("install");
  });

  test("names the steps of the clone's setup script that failed, though it recorded its revision", async () => {
    installMise();
    writeFileSync(
      join(project, SETUP),
      `${RECORDING_SETUP}echo '[cloud-setup] FAILED  apt-get install openssh-client' >"$HOME/.cloud-env-setup.log"\n`,
    );
    writeFileSync(join(home, ".cloud-env-setup.revision"), "0000\n");

    const { exitCode, stdout } = await runHook();

    expect(exitCode).toBe(0);
    expect(stdout).toContain("so this session ran the clone's, and a step of it failed");
    expect(stdout).toContain("[cloud-setup] FAILED  apt-get install openssh-client");
    expect(calls()).toContain("install");
  });

  test("says the clone's setup script was stopped at its time limit, and still installs the tools", async () => {
    installMise();
    writeFileSync(join(home, ".cloud-env-setup.revision"), "0000\n");
    // The link to this machine's timeout goes first: a write through it would replace the program itself.
    rmSync(join(bin, "timeout"));
    stub("timeout", "exit 124");

    const { exitCode, stdout } = await runHook();

    expect(exitCode).toBe(0);
    expect(stdout).toContain("running the clone's was stopped after 120 s");
    expect(calls()).toContain("install");
  });

  test("says the clone's setup script did not finish when the environment ran none", async () => {
    installMise();
    rmSync(join(home, ".cloud-env-setup.revision"));

    const { stdout } = await runHook();

    expect(stdout).toContain("(ran: none), and running the clone's did not finish");
  });

  test("says so and lets the session start when the environment has no mise", async () => {
    const { exitCode, stdout } = await runHook();

    expect(exitCode).toBe(0);
    expect(stdout).toContain("mise is not installed in this cloud environment");
  });

  test("hands a failed install to the session and links no tool", async () => {
    installMise();

    const { exitCode, stdout } = await runHook({ FAKE_MISE_FAILS: "1" });

    expect(exitCode).toBe(0);
    expect(stdout).toContain("mise install failed");
    expect(stdout).toContain("no lockfile URL for linux-x64");
    expect(existsSync(join(home, ".local/bin/bun"))).toBe(false);
  });
});

/** The programs `setup.sh` starts beside the five each test stubs. */
const SETUP_PROGRAMS = ["mktemp", "rm", "tee", "dirname", "chmod", "cp", "git"] as const;

/** `setup.sh` as the clone holds it. */
const setupText = (): string => readFileSync(join(REPOSITORY, SETUP), "utf8");

/**
 * Runs `setup.sh` as claude.ai does, from a copy without the file's final newline, with no network: `apt-get`
 * answers as the test says, `curl` writes a file that is not the release, and `tar` and `install` do what their
 * arguments ask, so a script that skipped the checksum would leave a `mise` behind; `lefthook` and `claude` record
 * their calls, `lefthook` with its directory, and `lefthook` answers as the test says.
 */
async function runSetup(env: Record<string, string> = {}, packages = "") {
  const copy = join(project, TOOLS, "setup-as-claude-ai-runs-it.sh");
  const text = setupText().replace("readonly PACKAGES=()", `readonly PACKAGES=(${packages})`);

  mkdirSync(join(project, ".claude/hooks"), { recursive: true });
  writeFileSync(join(project, ".claude/hooks/cloud-tools.sh"), readFileSync(HOOK));
  writeFileSync(copy, asClaudeAiHoldsIt(text));
  writeFileSync(join(project, SETUP), text);

  linkPrograms(SETUP_PROGRAMS);

  stub("apt-get", 'exit "${STUB_APT_EXIT:-0}"');
  stub(
    "curl",
    'while (($#)); do [[ $1 == --output ]] && out=$2; shift; done\nprintf "not the release" >"$out"',
  );
  stub("tar", 'mkdir -p "$4/mise/bin" && : >"$4/mise/bin/mise"');
  stub("install", ': >"$4"');
  stub("claude", 'printf \'%s\\n\' "$*" >>"$HOME/claude.calls"');
  stub(
    "lefthook",
    'printf \'%s %s\\n\' "$PWD" "$*" >>"$HOME/lefthook.calls"\nexit "${STUB_LEFTHOOK_EXIT:-0}"',
  );

  const { exitCode } = await runScript(copy, { GIT_TEMPLATE_DIR: join(home, "templates"), ...env });

  return { exitCode, log: readFileSync(join(home, ".cloud-env-setup.log"), "utf8") };
}

/** A `lefthook.yml` entry that notes the hook git ran. */
const noteJob = (hook: string) => `${hook}:\n  jobs:\n    - run: echo ${hook} >> .git/ran\n`;

type Git = (...args: string[]) => void;

interface LaterRepository {
  readonly clone: string;
  readonly git: Git;
}

/** A repository git creates once `setup.sh` ran, with the hooks of its templates. */
function laterRepository(env: Record<string, string> = {}): LaterRepository {
  const clone = join(root, "later");

  const identity = [
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "-c",
    "commit.gpgsign=false",
  ];

  const git: Git = (...args) => {
    const { exitCode, stderr } = Bun.spawnSync(["git", ...identity, "-C", clone, ...args], {
      env: {
        ...process.env,
        GIT_DIR: undefined,
        GIT_TEMPLATE_DIR: join(home, "templates"),
        ...env,
      },
    });

    expect({ exitCode, stderr: exitCode === 0 ? "" : stderr.toString() }).toEqual({
      exitCode: 0,
      stderr: "",
    });
  };

  mkdirSync(clone);
  git("init", "--quiet", "-b", "dev");

  return { clone, git };
}

/** Two commits, the first amended, then a merge: what fires `post-commit`, `post-rewrite` and `post-merge`. */
function commitAmendAndMerge(git: Git): void {
  git("commit", "--quiet", "--allow-empty", "-m", "one");
  git("commit", "--quiet", "--allow-empty", "--amend", "-m", "two");
  git("commit", "--quiet", "--allow-empty", "-m", "three");
  git("switch", "--quiet", "-c", "behind", "HEAD~1");
  git("merge", "--quiet", "--ff-only", "dev");
}

describe("setup.sh", () => {
  test("records the digest cloud-tools.sh takes of the clone's file, which then has nothing to say", async () => {
    const { exitCode } = await runSetup();

    expect(exitCode).toBe(0);
    expect(readFileSync(join(home, ".cloud-env-setup.revision"), "utf8")).toBe(
      `${revisionOf(setupText())}\n`,
    );

    writeFileSync(join(project, SETUP), setupText());
    installMise();

    expect(await runHook()).toEqual({ exitCode: 0, stdout: "" });
  });

  test("writes the settings a locked install from the clone needs", async () => {
    await runSetup();

    expect(readFileSync(join(home, ".config/mise/config.toml"), "utf8")).toBe(
      '[settings]\nyes = true\ntrusted_config_paths = ["/"]\ndisable_tools = ["claude"]\n',
    );
  });

  test("gives the clone it runs from the git pre-push hook, and each clone git makes after", async () => {
    await runSetup();

    const later = join(root, "later");
    const env = { ...process.env, GIT_DIR: undefined, GIT_TEMPLATE_DIR: join(home, "templates") };

    await Bun.spawn(["git", "clone", "--quiet", project, later], { env, stderr: "ignore" }).exited;

    for (const clone of [project, later]) {
      const hook = join(clone, ".git/hooks/pre-push");

      expect(readFileSync(hook, "utf8")).toContain("exec bash .claude/hooks/pre-push.sh");
      expect(statSync(hook).mode & 0o111).toBe(0o111);
    }
  });

  test("runs lefthook.yml's jobs after a commit, a rewrite and a merge, and keeps the pre-push hook", async () => {
    await runSetup();

    const { clone, git } = laterRepository();
    const prePush = readFileSync(join(clone, ".git/hooks/pre-push"), "utf8");

    writeFileSync(
      join(clone, "lefthook.yml"),
      ["pre-push", "post-commit", "post-rewrite", "post-merge"]
        .map((hook) => noteJob(hook))
        .join(""),
    );
    git("add", "lefthook.yml");
    commitAmendAndMerge(git);

    expect(readFileSync(join(clone, ".git/ran"), "utf8").trim().split("\n")).toEqual([
      "post-commit",
      "post-commit",
      "post-rewrite",
      "post-commit",
      "post-merge",
    ]);
    expect(readFileSync(join(clone, ".git/hooks/pre-push"), "utf8")).toBe(prePush);
  });

  test("starts no lefthook in a repository without a lefthook.yml", async () => {
    await runSetup();
    rmSync(join(home, "lefthook.calls"));

    const { git } = laterRepository({ HOME: home, PATH: `${bin}:${process.env["PATH"]}` });

    commitAmendAndMerge(git);

    expect(existsSync(join(home, "lefthook.calls"))).toBe(false);
  });

  test("replaces no pre-push hook the clone has", async () => {
    const hook = join(project, ".git/hooks/pre-push");

    await Bun.spawn(["git", "init", "--quiet", project], {
      env: { ...process.env, GIT_DIR: undefined },
    }).exited;
    mkdirSync(join(project, ".git/hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nexit 0\n");

    await runSetup();

    expect(readFileSync(hook, "utf8")).toBe("#!/bin/sh\nexit 0\n");
  });

  test("installs the clone's tools, which no hook installs for a project's thread", async () => {
    installMise();
    // Where setup.sh puts mise, off the PATH claude.ai gives it.
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    renameSync(join(bin, "mise"), join(home, ".local/bin/mise"));

    const { log } = await runSetup();

    expect(calls()).toContain(`${realpathSync(join(project, TOOLS))} install --locked`);
    expect(existsSync(join(home, ".local/bin/bun"))).toBe(true);
    expect(log).not.toContain("FAILED  the tools");
  });

  test("lets the sessions start when a tool does not install, and logs why", async () => {
    installMise();

    const { exitCode, log } = await runSetup({ FAKE_MISE_FAILS: "1" });

    expect(exitCode).toBe(0);
    expect(log).toContain("no lockfile URL for linux-x64");
    expect(log).toContain("FAILED  the tools of");
  });

  test("installs no plugin, whose copy would take the place of the owner's claude.ai account's", async () => {
    await runSetup();

    expect(existsSync(join(home, "claude.calls"))).toBe(false);
  });

  test("installs the packages as lefthook.yml does after a pull, and leaves the git hooks alone", async () => {
    const { log } = await runSetup();

    expect(readFileSync(join(home, "lefthook.calls"), "utf8")).toBe(
      `${realpathSync(project)} run post-merge --no-auto-install\n`,
    );
    expect(log).not.toContain("FAILED  the packages");
  });

  test("lets the sessions start when the packages do not install", async () => {
    const { exitCode, log } = await runSetup({ STUB_LEFTHOOK_EXIT: "1" });

    expect(exitCode).toBe(0);
    expect(log).toContain("FAILED  the packages of");
  });

  test("installs no mise from a download whose checksum differs, and lets the sessions start", async () => {
    const { exitCode, log } = await runSetup();

    expect(exitCode).toBe(0);
    expect(log).toContain("FAILED  mise");
    expect(existsSync(join(home, ".local/bin/mise"))).toBe(false);
  });

  test("lets the sessions start when a package does not install", async () => {
    const { exitCode, log } = await runSetup({ STUB_APT_EXIT: "1" }, "jq");

    expect(exitCode).toBe(0);
    expect(log).toContain("FAILED  apt-get install jq");
  });
});

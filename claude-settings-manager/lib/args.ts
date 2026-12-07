/** The options a command takes: each of `values` reads the next argument, each of `flags` stands alone. */
export type OptionSpec = {
  readonly values: readonly string[];
  readonly flags: readonly string[];
};

export type Options = {
  readonly values: ReadonlyMap<string, string>;
  readonly flags: ReadonlySet<string>;
  /** `--help` or `-h` came before any unknown option. */
  readonly help: boolean;
  /** The first argument no option names, under `strict`. */
  readonly unknown: string | null;
};

/**
 * Reads `args` left to right. Under `strict`, `--help`, `-h` or an unknown argument stops the
 * reading and is answered; otherwise an unknown argument is skipped. An option given twice keeps
 * its last value, and one given last without its value reads as empty.
 */
export function parseOptions(args: readonly string[], spec: OptionSpec, strict: boolean): Options {
  const values = new Map<string, string>();
  const flags = new Set<string>();

  const answer = (help: boolean, unknown: string | null): Options => ({
    values,
    flags,
    help,
    unknown,
  });

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";

    if (spec.values.includes(arg)) {
      values.set(arg, args[index + 1] ?? "");
      index += 1;
    } else if (spec.flags.includes(arg)) {
      flags.add(arg);
    } else if (strict && (arg === "--help" || arg === "-h")) {
      return answer(true, null);
    } else if (strict) {
      return answer(false, arg);
    }
  }

  return answer(false, null);
}

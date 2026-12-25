export interface ParsedSandboxCommand {
  name: string;
  args: string[];
}

export interface CommandSpec {
  name: string;
  usage: string;
  description: string;
  example: string;
}

export const SANDBOX_COMMANDS: CommandSpec[] = [
  { name: 'help', usage: 'help', description: 'List all built-in sandbox commands.', example: 'help' },
  { name: 'ls', usage: 'ls [dir]', description: 'List files inside the workspace sandbox.', example: 'ls' },
  { name: 'pwd', usage: 'pwd', description: 'Show the current sandbox workspace folder.', example: 'pwd' },
  { name: 'cat', usage: 'cat <file>', description: 'Print the contents of a workspace text file.', example: 'cat welcome.md' },
  { name: 'head', usage: 'head <file> [lines]', description: 'Show the first N lines of a file (default 10).', example: 'head welcome.md 5' },
  { name: 'wc', usage: 'wc <file>', description: 'Count lines, words, and bytes in a file.', example: 'wc welcome.md' },
  { name: 'touch', usage: 'touch <file>', description: 'Create an empty file inside the workspace.', example: 'touch notes.txt' },
  { name: 'mkdir', usage: 'mkdir <dir>', description: 'Create a folder inside the workspace.', example: 'mkdir projects' },
  { name: 'echo', usage: 'echo <text>', description: 'Print text back to the console.', example: 'echo Hello DeskLite' },
  { name: 'date', usage: 'date', description: 'Display the current date and time.', example: 'date' },
  { name: 'whoami', usage: 'whoami', description: 'Show the active runtime user name.', example: 'whoami' },
  { name: 'uname', usage: 'uname', description: 'Display operating system and architecture.', example: 'uname' },
  { name: 'uptime', usage: 'uptime', description: 'Show system uptime and load info.', example: 'uptime' },
  { name: 'df', usage: 'df', description: 'Check available disk space.', example: 'df' },
  { name: 'sysinfo', usage: 'sysinfo', description: 'Show CPU, memory, and runtime summary.', example: 'sysinfo' },
  { name: 'calc', usage: 'calc <expression>', description: 'Evaluate basic math safely (+, -, *, /, %, parens).', example: 'calc (120 * 1.15) + 40' },
  { name: 'find', usage: 'find [query]', description: 'Search files by name inside the workspace.', example: 'find md' },
  { name: 'node', usage: 'node -v', description: 'Display installed Node.js version.', example: 'node -v' },
  { name: 'clear', usage: 'clear', description: 'Clear the terminal screen.', example: 'clear' },
];

const ALLOWED_COMMAND_NAMES = new Set(SANDBOX_COMMANDS.map((c) => c.name));

/**
 * Splits a simple command string into tokens respecting single and double quotes.
 * Rejects unquoted shell chaining, redirection, or command substitution tokens.
 */
export function parseSandboxCommand(input: string): { ok: true; parsed: ParsedSandboxCommand } | { ok: false; error: string } {
  const trimmed = (input ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a command to run (type "help" to see available commands).' };
  }
  if (trimmed.length > 500) {
    return { ok: false, error: 'Command is too long (maximum 500 characters).' };
  }

  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === ';' || ch === '|' || ch === '&' || ch === '`' || ch === '>' || ch === '<' || ch === '$') {
      return {
        ok: false,
        error: `Shell operator "${ch}" is blocked in the lite sandbox. Use the OS Command Builder to copy full shell scripts for your own computer.`,
      };
    }

    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }

    current += ch;
  }

  if (quote) {
    return { ok: false, error: 'Unclosed quote in command.' };
  }
  if (current.length > 0) {
    tokens.push(current);
  }

  const [rawName, ...args] = tokens;
  const name = rawName.toLowerCase();

  if (!ALLOWED_COMMAND_NAMES.has(name)) {
    return {
      ok: false,
      error: `"${rawName}" is not in the sandbox allowlist. Type "help" for runnable commands, or ask the Assistant to generate a copyable command for your PC.`,
    };
  }

  if (name === 'node' && (args.length !== 1 || (args[0] !== '-v' && args[0] !== '--version'))) {
    return { ok: false, error: 'Only "node -v" or "node --version" is allowed in the sandbox.' };
  }

  return { ok: true, parsed: { name, args } };
}

/**
 * Evaluates a safe arithmetic expression without eval/Function.
 * Supports +, -, *, /, %, parentheses, decimals, and unary minus/plus.
 */
export function evaluateMathExpression(raw: string): number {
  const expr = (raw ?? '').replace(/\s+/g, '');
  if (!expr) {
    throw new Error('Provide a math expression, e.g. calc (24 * 7) + 12');
  }
  if (!/^[0-9+\-*/().%]+$/.test(expr)) {
    throw new Error('Only numbers and + - * / % ( ) operators are supported.');
  }

  let pos = 0;

  function peek(): string {
    return expr[pos] ?? '';
  }

  function consume(): string {
    return expr[pos++] ?? '';
  }

  function parseExpression(): number {
    let value = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = consume();
      const right = parseTerm();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }

  function parseTerm(): number {
    let value = parseFactor();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = consume();
      const right = parseFactor();
      if ((op === '/' || op === '%') && right === 0) {
        throw new Error('Division by zero is not allowed.');
      }
      if (op === '*') value *= right;
      else if (op === '/') value /= right;
      else value %= right;
    }
    return value;
  }

  function parseFactor(): number {
    if (peek() === '+') {
      consume();
      return parseFactor();
    }
    if (peek() === '-') {
      consume();
      return -parseFactor();
    }
    if (peek() === '(') {
      consume();
      const inner = parseExpression();
      if (consume() !== ')') {
        throw new Error('Mismatched parentheses.');
      }
      return inner;
    }
    const start = pos;
    let dotSeen = false;
    while (/[0-9.]/.test(peek())) {
      if (peek() === '.') {
        if (dotSeen) throw new Error('Invalid number format.');
        dotSeen = true;
      }
      consume();
    }
    const numStr = expr.slice(start, pos);
    if (!numStr || numStr === '.') {
      throw new Error(`Unexpected token near "${expr.slice(pos)}".`);
    }
    return Number(numStr);
  }

  const result = parseExpression();
  if (pos !== expr.length || !Number.isFinite(result)) {
    throw new Error('Could not evaluate expression.');
  }
  return Math.round(result * 1e10) / 1e10;
}

/**
 * Flags potentially destructive shell commands when classifying AI-suggested OS commands.
 */
export function classifyCommandRisk(command: string): 'safe' | 'caution' {
  const lower = (command ?? '').toLowerCase();
  const cautionPatterns = [
    /\brm\b/,
    /\bdel\b/,
    /\brmdir\b/,
    /\bremove-item\b/,
    /\bformat\b/,
    /\bdiskpart\b/,
    /\bdd\b/,
    /\bmkfs\b/,
    /\bsudo\b/,
    /\bkill\b/,
    /\btaskkill\b/,
    /\bstop-process\b/,
    /\bshutdown\b/,
    /\breboot\b/,
    /\breg\s+(add|delete)\b/,
    /\bchmod\b/,
    /\bchown\b/,
    /\bcurl\b.*\|/,
    /\bwget\b.*\|/,
    /\biex\b/,
  ];
  return cautionPatterns.some((pattern) => pattern.test(lower)) ? 'caution' : 'safe';
}

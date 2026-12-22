import type { CommandSpec, NodeSpec } from "../help/spec";
import { changes } from "./changes";
import { connGroup } from "./conn";
import { feed } from "./feed";
import { help } from "./help";
import { incident } from "./incident";
import { mark } from "./mark";
import { patterns } from "./patterns";
import { search } from "./search";
import { ship } from "./ship";
import { skillGroup } from "./skill";
import { stats } from "./stats";
import { tail } from "./tail";
import { tokenGroup } from "./token";
import { trace } from "./trace";
import { watch } from "./watch";

/** Every top-level command and group, in the order `plog --help` lists them. */
export const tree: readonly NodeSpec[] = [
  connGroup,
  tokenGroup,
  skillGroup,
  search,
  tail,
  watch,
  mark,
  feed,
  ship,
  stats,
  patterns,
  trace,
  changes,
  incident,
  help,
];

/** Every runnable command, groups flattened. */
export function allCommands(nodes: readonly NodeSpec[] = tree): CommandSpec[] {
  return nodes.flatMap((n) => (n.kind === "group" ? [...n.children] : [n]));
}

export function children(node: NodeSpec | undefined): readonly NodeSpec[] {
  if (!node) return tree;
  return node.kind === "group" ? node.children : [];
}

/** The node at `path` (`["conn", "add"]`), or undefined. */
export function findNode(path: readonly string[]): NodeSpec | undefined {
  let node: NodeSpec | undefined;
  for (const word of path) {
    node = children(node).find((c) => c.path[c.path.length - 1] === word);
    if (!node) return undefined;
  }
  return node;
}

/** Text files taken into the single programs (single.ts); Bun reads them, not Node. */
declare module "*.md" {
  const text: string;
  export default text;
}

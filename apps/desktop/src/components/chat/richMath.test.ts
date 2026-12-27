import { describe, expect, it } from "vitest";
import { guardMath } from "./richMath";

describe("guardMath", () => {
  it("leaves dollar-free text untouched", () => {
    expect(guardMath("No money here.")).toEqual({ text: "No money here.", math: false });
  });

  it("escapes prices so remark-math cannot pair them", () => {
    for (const text of ["It costs $5 and $10.", "From $1,200 to $3,400 a month", "Pay $5. Then $6", "$20 per seat"]) {
      const guarded = guardMath(text);
      expect(guarded.math, text).toBe(false);
      expect(guarded.text.replaceAll("\\$", "$"), text).toBe(text);
      expect(guarded.text, text).not.toMatch(/(^|[^\\])\$/);
    }
  });

  it("keeps real inline and display math", () => {
    expect(guardMath("Energy is $E = mc^2$ here.")).toEqual({ text: "Energy is $E = mc^2$ here.", math: true });
    expect(guardMath("$2x + 1$").math).toBe(true);
    expect(guardMath("Grows as $2^n$.")).toEqual({ text: "Grows as $2^n$.", math: true });
    expect(guardMath("$$\n\\int_0^1 x\\,dx\n$$")).toEqual({ text: "$$\n\\int_0^1 x\\,dx\n$$", math: true });
  });

  it("pairs a price with nothing while math still follows it", () => {
    expect(guardMath("Pay $5. Also $x$ holds.")).toEqual({ text: "Pay \\$5. Also $x$ holds.", math: true });
  });

  it("never pairs across a paragraph break", () => {
    expect(guardMath("costs $a\n\nand b$").math).toBe(false);
  });

  it("escapes an unclosed display block, so a streaming equation stays text", () => {
    expect(guardMath("Here:\n\n$$\n\\frac{1}{")).toEqual({ text: "Here:\n\n\\$\\$\n\\frac{1}{", math: false });
  });

  it("copies code fences and code spans untouched", () => {
    expect(guardMath("    echo $PATH\n    echo $HOME").text).toBe("    echo $PATH\n    echo $HOME");
    const text = "Run `echo $HOME $PATH` first.\n\n```sh\necho $5 $10\n```\n\n- step\n    ```bash\n    export A=$B\n    ```\n";
    expect(guardMath(text)).toEqual({ text, math: false });
  });

  it("keeps an unclosed fence open to the end, as a streaming one is", () => {
    const text = "```ts\nconst price = `$${a}`;\nconst b = '$5';";
    expect(guardMath(text).text).toBe(text);
  });

  it("leaves an already escaped dollar alone", () => {
    expect(guardMath("Cost \\$5")).toEqual({ text: "Cost \\$5", math: false });
  });
});

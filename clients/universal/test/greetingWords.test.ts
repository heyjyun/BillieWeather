import { expect, it } from "vitest";
import { isGreetingWord, personalize } from "../src/services/greeting";

const greeting = { named: "Good evening, {name}!", plain: "Good evening!" };
it("never greets a nickname that is itself a greeting (no \"Good evening, hello!\")", () => {
  expect(personalize(greeting, "hello")).toBe("Good evening!");
  expect(personalize(greeting, " Hi! ")).toBe("Good evening!");
  expect(personalize(greeting, "你好")).toBe("Good evening!");
  expect(personalize(greeting, "Jyun")).toBe("Good evening, Jyun!");
  expect(personalize(greeting, "Hello Kitty")).toBe("Good evening, Hello Kitty!");
  expect(isGreetingWord("안녕하세요")).toBe(true);
});

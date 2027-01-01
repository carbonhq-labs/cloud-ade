import { expect, it } from "vitest";
import { peopleOf } from "./LivePeople";

const seat = (seat: string, user: string, name: string, agent?: string) => ({ seat, user, name, agent, state: null });

it("lists you first, then everyone else once, with an agent on its own", () => {
  const you = seat("1", "ada", "Ada");
  const people = [seat("2", "zoe", "Zoe"), seat("3", "bo", "Bo"), seat("4", "bo", "Bo"), seat("5", "bo", "Bo", "Claude"), seat("6", "ada", "Ada")];
  expect(peopleOf({ you, people }).map(({ name, seats }) => [name, seats.length])).toEqual([["Ada", 0], ["Bo", 2], ["Claude (Bo)", 1], ["Zoe", 1]]);
  expect(peopleOf({ you, people: [] }).map(({ name }) => name)).toEqual(["Ada"]);
  expect(peopleOf({ you: null, people: [] })).toEqual([]);
});

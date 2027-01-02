import { expect, it } from "vitest";
import { leadOf, peopleOf } from "./LivePeople";

const seat = (seat: string, user: string, name: string, agent?: string) => ({ seat, user, name, agent, state: null });

it("lists you first, then everyone else once, with an agent on its own", () => {
  const you = seat("1", "ada", "Ada");
  const people = [seat("2", "zoe", "Zoe"), seat("3", "bo", "Bo"), seat("4", "bo", "Bo"), seat("5", "bo", "Bo", "Claude"), seat("6", "ada", "Ada")];
  expect(peopleOf({ you, people }).map(({ name, seats }) => [name, seats.length])).toEqual([["Ada", 0], ["Bo", 2], ["Claude (Bo)", 1], ["Zoe", 1]]);
  expect(peopleOf({ you, people: [] }).map(({ name }) => name)).toEqual(["Ada"]);
  expect(peopleOf({ you: null, people: [] })).toEqual([]);
});

it("follows whoever the followed one follows, and nobody where that comes back around", () => {
  const on = (name: string, follow?: string) => ({ ...seat(name, name, name), state: { follow: follow ?? null } });
  const lead = (...people: ReturnType<typeof on>[]) => leadOf({ seat: "me", people }, people[0])?.seat;
  expect(lead(on("bo"))).toBe("bo");
  expect(lead(on("bo", "cy"), on("cy"))).toBe("cy");
  expect(lead(on("bo", "gone"))).toBe("bo");
  expect(lead(on("bo", "me"))).toBeUndefined();
  expect(lead(on("bo", "cy"), on("cy", "me"))).toBeUndefined();
  expect(lead(on("bo", "cy"), on("cy", "bo"))).toBeUndefined();
  expect(leadOf({ seat: "me", people: [] }, undefined)).toBeUndefined();
});

import { describe, expect, it } from "vitest";
import { approvalChoices, bareApprovalIsClear, choiceAnswer } from "./options";

describe("approvalChoices", () => {
  it("is null when the card's own buttons already say every option", () => {
    expect(approvalChoices(["approve", "reject"])).toBeNull();
    expect(approvalChoices(["Approve", "REJECT", "answer"])).toBeNull();
    expect(approvalChoices([])).toBeNull();
  });

  it("offers each option of the agent as an answer, as typed and once", () => {
    expect(approvalChoices(["opção A", " opção B ", "opção A"])).toEqual([
      { option: "opção A", label: "opção A", decision: "answered" },
      { option: "opção B", label: "opção B", decision: "answered" },
    ]);
  });

  it("keeps approve as a decision in a mixed list and leaves reject to its own button", () => {
    expect(approvalChoices(["approve", "Esperar até segunda", "reject"])).toEqual([
      { option: "approve", label: "Aprovar", decision: "approved" },
      { option: "Esperar até segunda", label: "Esperar até segunda", decision: "answered" },
    ]);
  });
});

describe("bareApprovalIsClear", () => {
  it("is false only when approving would not say which option", () => {
    expect(bareApprovalIsClear(["approve", "reject"])).toBe(true);
    expect(bareApprovalIsClear([])).toBe(true);
    expect(bareApprovalIsClear(["approve", "Esperar"])).toBe(true);
    expect(bareApprovalIsClear(["Calma", "Viva"])).toBe(false);
  });
});

describe("choiceAnswer", () => {
  it("is the option, with the note under it", () => {
    expect(choiceAnswer("Calma", "  ")).toBe("Calma");
    expect(choiceAnswer("Calma", " só na sala 3 ")).toBe("Calma\n\nsó na sala 3");
  });
});

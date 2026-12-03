import type { AllocationProblem } from "./loanRepayment";

export class AllocationError extends Error {
  constructor(readonly problem: AllocationProblem) {
    super(problem);
    this.name = "AllocationError";
  }
}

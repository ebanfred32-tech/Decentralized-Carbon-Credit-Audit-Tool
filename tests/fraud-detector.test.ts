import { describe, expect, it, vi, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface FraudFlag {
  flagged: boolean;
  fraudScore: number;
  reasons: string[];
  timestamp: number;
  reporter: string;
}

interface FraudReport {
  creditId: number;
  reporter: string;
  metadata: string;
  evidenceHash: Uint8Array; // Simulate buff 32
  status: string;
  timestamp: number;
  resolver?: string;
  resolutionTimestamp?: number;
}

interface ContractState {
  paused: boolean;
  admin: string;
  fraudThreshold: number;
  fraudFlags: Map<number, FraudFlag>;
  fraudReports: Map<number, FraudReport>;
  reportCounter: number;
  // Mocked external states
  creditDetails: Map<number, { hash: Uint8Array; issuer: string; emissionAmount: number; oracleVerified: boolean }>;
  transferHistory: Map<number, Array<{ from: string; to: string; block: number }>>;
  oracleVerifications: Map<string, boolean>; // hash as string for simplicity
  blacklisted: Set<number>;
  rewardsIssued: Map<string, number>;
}

// Mock contract implementation
class FraudDetectorMock {
  private state: ContractState = {
    paused: false,
    admin: "deployer",
    fraudThreshold: 70,
    fraudFlags: new Map(),
    fraudReports: new Map(),
    reportCounter: 0,
    creditDetails: new Map(),
    transferHistory: new Map(),
    oracleVerifications: new Map(),
    blacklisted: new Set(),
    rewardsIssued: new Map(),
  };

  private ERR_NOT_AUTHORIZED = 100;
  private ERR_INVALID_CREDIT_ID = 101;
  private ERR_ALREADY_FLAGGED = 102;
  private ERR_NO_FRAUD_DETECTED = 103;
  private ERR_INVALID_REPORT = 104;
  private ERR_PAUSED = 105;
  private ERR_INVALID_THRESHOLD = 106;
  private ERR_METADATA_TOO_LONG = 107;
  private ERR_REPORT_ALREADY_RESOLVED = 108;
  private ERR_INSUFFICIENT_EVIDENCE = 109;
  private ERR_ORACLE_FAILURE = 110;
  private MAX_REPORT_METADATA_LEN = 500;
  private MAX_TRANSFER_FREQUENCY = 5;
  private BLOCK_WINDOW = 10;
  private currentBlock = 1000; // Simulated block height

  // Simulate block height
  private getBlockHeight(): number {
    return this.currentBlock;
  }

  // Mock setters for test setup
  setCreditDetails(creditId: number, details: { hash: Uint8Array; issuer: string; emissionAmount: number; oracleVerified: boolean }) {
    this.state.creditDetails.set(creditId, details);
  }

  setTransferHistory(creditId: number, history: Array<{ from: string; to: string; block: number }>) {
    this.state.transferHistory.set(creditId, history);
  }

  setOracleVerification(hash: string, verified: boolean) {
    this.state.oracleVerifications.set(hash, verified);
  }

  advanceBlock() {
    this.currentBlock++;
  }

  getFraudFlag(creditId: number): ClarityResponse<FraudFlag | null> {
    return { ok: true, value: this.state.fraudFlags.get(creditId) ?? null };
  }

  getFraudReport(reportId: number): ClarityResponse<FraudReport | null> {
    return { ok: true, value: this.state.fraudReports.get(reportId) ?? null };
  }

  getFraudThreshold(): ClarityResponse<number> {
    return { ok: true, value: this.state.fraudThreshold };
  }

  isPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.paused };
  }

  getAdmin(): ClarityResponse<string> {
    return { ok: true, value: this.state.admin };
  }

  detectFraud(caller: string, creditId: number): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const score = this.calculateFraudScore(creditId);
    if (score >= this.state.fraudThreshold) {
      this.state.fraudFlags.set(creditId, {
        flagged: true,
        fraudScore: score,
        reasons: ["High fraud score"],
        timestamp: this.getBlockHeight(),
        reporter: caller,
      });
      this.state.blacklisted.add(creditId); // Simulate blacklist
      return { ok: true, value: true };
    }
    return { ok: false, value: this.ERR_NO_FRAUD_DETECTED };
  }

  submitFraudReport(caller: string, creditId: number, metadata: string, evidenceHash: Uint8Array): ClarityResponse<number> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    if (metadata.length > this.MAX_REPORT_METADATA_LEN) {
      return { ok: false, value: this.ERR_METADATA_TOO_LONG };
    }
    const reportId = this.state.reportCounter + 1;
    this.state.reportCounter = reportId;
    this.state.fraudReports.set(reportId, {
      creditId,
      reporter: caller,
      metadata,
      evidenceHash,
      status: "pending",
      timestamp: this.getBlockHeight(),
    });
    return { ok: true, value: reportId };
  }

  resolveFraudReport(caller: string, reportId: number, confirm: boolean, reason: string): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    const report = this.state.fraudReports.get(reportId);
    if (!report) {
      return { ok: false, value: this.ERR_INVALID_REPORT };
    }
    if (report.resolver) {
      return { ok: false, value: this.ERR_REPORT_ALREADY_RESOLVED };
    }
    report.status = confirm ? "confirmed" : "rejected";
    report.resolver = caller;
    report.resolutionTimestamp = this.getBlockHeight();
    if (confirm) {
      this.state.fraudFlags.set(report.creditId, {
        flagged: true,
        fraudScore: 100,
        reasons: [reason],
        timestamp: this.getBlockHeight(),
        reporter: report.reporter,
      });
      this.state.blacklisted.add(report.creditId);
      const currentReward = this.state.rewardsIssued.get(report.reporter) ?? 0;
      this.state.rewardsIssued.set(report.reporter, currentReward + 100);
    }
    return { ok: true, value: true };
  }

  pauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    this.state.paused = true;
    return { ok: true, value: true };
  }

  unpauseContract(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    this.state.paused = false;
    return { ok: true, value: true };
  }

  setFraudThreshold(caller: string, newThreshold: number): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    if (newThreshold <= 0 || newThreshold > 100) {
      return { ok: false, value: this.ERR_INVALID_THRESHOLD };
    }
    this.state.fraudThreshold = newThreshold;
    return { ok: true, value: true };
  }

  setAdmin(caller: string, newAdmin: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    this.state.admin = newAdmin;
    return { ok: true, value: true };
  }

  private calculateFraudScore(creditId: number): number {
    let score = 0;
    score += this.checkDoubleCounting(creditId);
    score += this.checkTransferFrequency(creditId);
    score += this.checkOracleMismatch(creditId);
    return Math.floor(score / 3);
  }

  private checkDoubleCounting(creditId: number): number {
    const details = this.state.creditDetails.get(creditId);
    if (!details) return 100; // Invalid as fraud
    // Simulate duplicate check: assume no duplicates for mock unless set
    return 0;
  }

  private checkTransferFrequency(creditId: number): number {
    const history = this.state.transferHistory.get(creditId) ?? [];
    const recent = history.filter(t => t.block >= this.getBlockHeight() - this.BLOCK_WINDOW);
    return recent.length > this.MAX_TRANSFER_FREQUENCY ? 100 : 0;
  }

  private checkOracleMismatch(creditId: number): number {
    const details = this.state.creditDetails.get(creditId);
    if (!details) return 100;
    const hashStr = details.hash.toString();
    const verified = this.state.oracleVerifications.get(hashStr) ?? false;
    return verified ? 0 : 100;
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  auditor: "wallet_1",
  user1: "wallet_2",
};

const mockHash = new Uint8Array(32).fill(0);

describe("FraudDetector Contract", () => {
  let contract: FraudDetectorMock;

  beforeEach(() => {
    contract = new FraudDetectorMock();
    vi.resetAllMocks();
  });

  it("should initialize with correct defaults", () => {
    expect(contract.getFraudThreshold()).toEqual({ ok: true, value: 70 });
    expect(contract.isPaused()).toEqual({ ok: true, value: false });
    expect(contract.getAdmin()).toEqual({ ok: true, value: "deployer" });
  });

  it("should allow admin to pause and unpause", () => {
    const pause = contract.pauseContract(accounts.deployer);
    expect(pause).toEqual({ ok: true, value: true });
    expect(contract.isPaused()).toEqual({ ok: true, value: true });

    const unpause = contract.unpauseContract(accounts.deployer);
    expect(unpause).toEqual({ ok: true, value: true });
    expect(contract.isPaused()).toEqual({ ok: true, value: false });
  });

  it("should prevent non-admin from pausing", () => {
    const pause = contract.pauseContract(accounts.user1);
    expect(pause).toEqual({ ok: false, value: 100 });
  });

  it("should not detect fraud if score below threshold", () => {
    contract.setCreditDetails(1, { hash: mockHash, issuer: accounts.user1, emissionAmount: 1000, oracleVerified: true });
    contract.setOracleVerification(mockHash.toString(), true);

    const detect = contract.detectFraud(accounts.auditor, 1);
    expect(detect).toEqual({ ok: false, value: 103 });
  });

  it("should submit fraud report", () => {
    const submit = contract.submitFraudReport(accounts.auditor, 1, "Suspicious activity", mockHash);
    expect(submit).toEqual({ ok: true, value: 1 });
    const report = contract.getFraudReport(1);
    expect(report).toEqual({
      ok: true,
      value: expect.objectContaining({ status: "pending", reporter: accounts.auditor }),
    });
  });

  it("should prevent long metadata in report", () => {
    const longMetadata = "a".repeat(501);
    const submit = contract.submitFraudReport(accounts.auditor, 1, longMetadata, mockHash);
    expect(submit).toEqual({ ok: false, value: 107 });
  });

  it("should resolve fraud report as admin", () => {
    contract.submitFraudReport(accounts.auditor, 1, "Test report", mockHash);
    const resolve = contract.resolveFraudReport(accounts.deployer, 1, true, "Confirmed fraud");
    expect(resolve).toEqual({ ok: true, value: true });
    const report = contract.getFraudReport(1);
    expect(report).toEqual({
      ok: true,
      value: expect.objectContaining({ status: "confirmed", resolver: accounts.deployer }),
    });
    expect(contract.state.rewardsIssued.get(accounts.auditor)).toBe(100);
  });

  it("should prevent non-admin from resolving report", () => {
    contract.submitFraudReport(accounts.auditor, 1, "Test report", mockHash);
    const resolve = contract.resolveFraudReport(accounts.user1, 1, true, "Unauthorized");
    expect(resolve).toEqual({ ok: false, value: 100 });
  });

  it("should set new fraud threshold as admin", () => {
    const setThreshold = contract.setFraudThreshold(accounts.deployer, 80);
    expect(setThreshold).toEqual({ ok: true, value: true });
    expect(contract.getFraudThreshold()).toEqual({ ok: true, value: 80 });
  });

  it("should prevent invalid threshold", () => {
    const setThreshold = contract.setFraudThreshold(accounts.deployer, 101);
    expect(setThreshold).toEqual({ ok: false, value: 106 });
  });
});
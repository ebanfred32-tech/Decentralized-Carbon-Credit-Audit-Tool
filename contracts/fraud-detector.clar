;; FraudDetector.clar
;; Core smart contract for detecting fraud in carbon credits
;; Integrates with CarbonCreditRegistry, TransactionLogger, DataOracle, BlacklistManager, and RewardToken

;; Constants
(define-constant ERR-NOT-AUTHORIZED u100)
(define-constant ERR-INVALID-CREDIT-ID u101)
(define-constant ERR-ALREADY-FLAGGED u102)
(define-constant ERR-NO-FRAUD-DETECTED u103)
(define-constant ERR-INVALID-REPORT u104)
(define-constant ERR-PAUSED u105)
(define-constant ERR-INVALID-THRESHOLD u106)
(define-constant ERR-METADATA-TOO-LONG u107)
(define-constant ERR-REPORT-ALREADY-RESOLVED u108)
(define-constant ERR-INSUFFICIENT-EVIDENCE u109)
(define-constant ERR-ORACLE-FAILURE u110)

(define-constant MAX-REPORT-METADATA-LEN u500)
(define-constant DEFAULT-FRAUD-THRESHOLD u70) ;; Score out of 100
(define-constant MAX-TRANSFER-FREQUENCY u5) ;; Max transfers per block window
(define-constant BLOCK-WINDOW u10) ;; Blocks to check for frequency

;; Data Variables
(define-data-var contract-paused bool false)
(define-data-var admin principal tx-sender)
(define-data-var fraud-threshold uint DEFAULT-FRAUD-THRESHOLD)

;; Data Maps
(define-map fraud-flags
  { credit-id: uint }
  {
    flagged: bool,
    fraud-score: uint,
    reasons: (list 5 (string-utf8 100)),
    timestamp: uint,
    reporter: principal
  }
)

(define-map fraud-reports
  { report-id: uint }
  {
    credit-id: uint,
    reporter: principal,
    metadata: (string-utf8 500),
    evidence-hash: (buff 32),
    status: (string-utf8 20), ;; "pending", "confirmed", "rejected"
    timestamp: uint,
    resolver: (optional principal),
    resolution-timestamp: (optional uint)
  }
)

(define-map report-counters { counter: uint } { value: uint }) ;; Global counter for report IDs

;; Traits for integration
(define-trait registry-trait
  (
    (get-credit-details (uint) (response {hash: (buff 32), issuer: principal, emission-amount: uint, oracle-verified: bool} uint))
  )
)

(define-trait logger-trait
  (
    (get-transfer-history (uint) (response (list 50 {from: principal, to: principal, block: uint}) uint))
  )
)

(define-trait oracle-trait
  (
    (verify-emission-hash ((buff 32)) (response bool uint))
  )
)

(define-trait blacklist-trait
  (
    (add-to-blacklist (uint principal) (response bool uint))
  )
)

(define-trait reward-trait
  (
    (issue-reward (principal uint) (response bool uint))
  )
)

;; Read-Only Functions
(define-read-only (get-fraud-flag (credit-id uint))
  (map-get? fraud-flags {credit-id: credit-id})
)

(define-read-only (get-fraud-report (report-id uint))
  (map-get? fraud-reports {report-id: report-id})
)

(define-read-only (get-fraud-threshold)
  (var-get fraud-threshold)
)

(define-read-only (is-paused)
  (var-get contract-paused)
)

(define-read-only (get-admin)
  (var-get admin)
)

(define-read-only (calculate-fraud-score (credit-id uint))
  (let
    (
      (double-count-score (check-double-counting credit-id))
      (transfer-freq-score (check-transfer-frequency credit-id))
      (oracle-mismatch-score (check-oracle-mismatch credit-id))
      (total-score (+ double-count-score transfer-freq-score oracle-mismatch-score))
    )
    (/ total-score u3) ;; Average score
  )
)

;; Private Functions
(define-private (check-double-counting (credit-id uint))
  (let
    (
      (details (unwrap! (contract-call? .CarbonCreditRegistry get-credit-details credit-id) ERR-INVALID-CREDIT-ID))
      (hash (get hash details))
      ;; Simulate check for duplicate hashes across registry
      (is-duplicate (is-some (map-get? used-hashes {hash: hash})))
    )
    (if is-duplicate u100 u0)
  )
)

(define-private (check-transfer-frequency (credit-id uint))
  (let
    (
      (history (unwrap! (contract-call? .TransactionLogger get-transfer-history credit-id) ERR-INVALID-CREDIT-ID))
      (recent-transfers (filter recent-transfer? history))
      (count (len recent-transfers))
    )
    (if (> count MAX-TRANSFER-FREQUENCY) u100 u0)
  )
)

(define-private (recent-transfer? (transfer {from: principal, to: principal, block: uint}))
  (>= (get block transfer) (- block-height BLOCK-WINDOW))
)

(define-private (check-oracle-mismatch (credit-id uint))
  (let
    (
      (details (unwrap! (contract-call? .CarbonCreditRegistry get-credit-details credit-id) ERR-INVALID-CREDIT-ID))
      (hash (get hash details))
      (verified (unwrap! (contract-call? .DataOracle verify-emission-hash hash) ERR-ORACLE-FAILURE))
    )
    (if verified u0 u100)
  )
)

(define-private (flag-credit (credit-id uint) (score uint) (reasons (list 5 (string-utf8 100))) (reporter principal))
  (map-set fraud-flags
    {credit-id: credit-id}
    {
      flagged: true,
      fraud-score: score,
      reasons: reasons,
      timestamp: block-height,
      reporter: reporter
    }
  )
)

;; Public Functions
(define-public (detect-fraud (credit-id uint))
  (if (var-get contract-paused)
    (err ERR-PAUSED)
    (let
      (
        (score (calculate-fraud-score credit-id))
      )
      (if (>= score (var-get fraud-threshold))
        (begin
          (flag-credit credit-id score (list "High fraud score") tx-sender)
          (try! (contract-call? .BlacklistManager add-to-blacklist credit-id tx-sender))
          (ok true)
        )
        (err ERR-NO-FRAUD-DETECTED)
      )
    )
  )
)

(define-public (submit-fraud-report (credit-id uint) (metadata (string-utf8 500)) (evidence-hash (buff 32)))
  (if (var-get contract-paused)
    (err ERR-PAUSED)
    (if (> (len metadata) MAX-REPORT-METADATA-LEN)
      (err ERR-METADATA-TOO-LONG)
      (let
        (
          (report-id (+ (get value (map-get? report-counters {counter: u0}) u0) u1))
        )
        (map-set report-counters {counter: u0} {value: report-id})
        (map-set fraud-reports
          {report-id: report-id}
          {
            credit-id: credit-id,
            reporter: tx-sender,
            metadata: metadata,
            evidence-hash: evidence-hash,
            status: "pending",
            timestamp: block-height,
            resolver: none,
            resolution-timestamp: none
          }
        )
        (ok report-id)
      )
    )
  )
)

(define-public (resolve-fraud-report (report-id uint) (confirm bool) (reason (string-utf8 200)))
  (let
    (
      (report (unwrap! (map-get? fraud-reports {report-id: report-id}) ERR-INVALID-REPORT))
    )
    (if (var-get contract-paused)
      (err ERR-PAUSED)
      (if (not (is-eq tx-sender (var-get admin)))
        (err ERR-NOT-AUTHORIZED)
        (if (is-some (get resolver report))
          (err ERR-REPORT-ALREADY-RESOLVED)
          (begin
            (map-set fraud-reports
              {report-id: report-id}
              (merge report
                {
                  status: (if confirm "confirmed" "rejected"),
                  resolver: (some tx-sender),
                  resolution-timestamp: (some block-height)
                }
              )
            )
            (if confirm
              (begin
                (flag-credit (get credit-id report) u100 (list reason) (get reporter report))
                (try! (contract-call? .BlacklistManager add-to-blacklist (get credit-id report) (get reporter report)))
                (try! (contract-call? .RewardToken issue-reward (get reporter report) u100))
              )
              true
            )
            (ok true)
          )
        )
      )
    )
  )
)

(define-public (pause-contract)
  (if (is-eq tx-sender (var-get admin))
    (begin
      (var-set contract-paused true)
      (ok true)
    )
    (err ERR-NOT-AUTHORIZED)
  )
)

(define-public (unpause-contract)
  (if (is-eq tx-sender (var-get admin))
    (begin
      (var-set contract-paused false)
      (ok true)
    )
    (err ERR-NOT-AUTHORIZED)
  )
)

(define-public (set-fraud-threshold (new-threshold uint))
  (if (is-eq tx-sender (var-get admin))
    (if (and (> new-threshold u0) (<= new-threshold u100))
      (begin
        (var-set fraud-threshold new-threshold)
        (ok true)
      )
      (err ERR-INVALID-THRESHOLD)
    )
    (err ERR-NOT-AUTHORIZED)
  )
)

(define-public (set-admin (new-admin principal))
  (if (is-eq tx-sender (var-get admin))
    (begin
      (var-set admin new-admin)
      (ok true)
    )
    (err ERR-NOT-AUTHORIZED)
  )
)

(define-public (batch-detect-fraud (credit-ids (list 10 uint)))
  (fold batch-detect-fold credit-ids (ok true))
)

(define-private (batch-detect-fold (credit-id uint) (prev (response bool uint)))
  (match prev
    success (detect-fraud credit-id)
    error prev
  )
)
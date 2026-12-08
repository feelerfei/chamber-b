#!/usr/bin/env python3
"""
Independent Golden Data Self-Verification & Cross-Check Script (Zero External Dependencies).

Used in:
- Stage 1 (Gate 1): Verify all Golden Data JSON files in specs/golden/ are mathematically
  consistent with PRD v1.0 & Specs 02/04.
- Stage 3 (Gate 2): Re-run by Gemini Coordinator to independently cross-check core domain rules.
"""

import json
import sys
from datetime import date
from pathlib import Path

GOLDEN_DIR = Path(__file__).resolve().parent.parent / "specs" / "golden"

VALID_TITLES = {
    "会长": "PRESIDENT",
    "常务副会长": "EXEC_VICE_PRESIDENT",
    "副会长": "VICE_PRESIDENT",
    "秘书长": "SECRETARY_GENERAL",
    "理事": "COUNCIL_MEMBER",
    "会员": "MEMBER",
}

ORG_SUFFIXES = ("股份有限公司", "有限责任公司", "有限公司")


def parse_iso_date(s: str) -> date:
    return date.fromisoformat(s)


def compute_dues_status(
    is_pending_verify: bool,
    expected_amount_fen,
    paid_amount_fen: int,
    due_date: str,
    deferred_due_date,
    today: str,
):
    has_valid_deferral = (
        deferred_due_date is not None and deferred_due_date > due_date
    )
    effective_due_date = deferred_due_date if has_valid_deferral else due_date

    if is_pending_verify:
        status = "PENDING_VERIFY"
    elif expected_amount_fen is None:
        status = "TBD"
    elif paid_amount_fen > expected_amount_fen:
        status = "OVERPAID"
    elif expected_amount_fen == 0:
        status = "EXEMPT"
    elif paid_amount_fen == expected_amount_fen:
        status = "PAID"
    elif has_valid_deferral and deferred_due_date >= today:
        status = "DEFERRED"
    elif today > effective_due_date:
        status = "OVERDUE"
    else:
        status = "UNPAID"

    return {"status": status, "effectiveDueDate": effective_due_date}


def compute_dues_summary(today: str, records: list):
    total_records = len(records)
    countable_records = 0
    receivable_fen = 0
    applied_paid_fen = 0
    unpaid_fen = 0
    overpaid_fen = 0
    overdue_fen = 0
    pending_verify_count = 0
    pending_verify_paid_fen = 0
    tbd_count = 0
    total_paid_fen = 0

    for r in records:
        paid = r["paidAmountFen"]
        expected = r["expectedAmountFen"]
        is_pv = r["isPendingVerify"]
        total_paid_fen += paid

        st = compute_dues_status(
            is_pv, expected, paid, r["dueDate"], r["deferredDueDate"], today
        )["status"]

        if is_pv:
            pending_verify_count += 1
            pending_verify_paid_fen += paid
        elif expected is None:
            tbd_count += 1
            if paid != 0:
                raise AssertionError(
                    f"Domain invariant violation: TBD record has non-zero paid={paid}"
                )
        else:
            countable_records += 1
            receivable_fen += expected
            applied = min(paid, expected)
            unpaid = max(0, expected - paid)
            overpaid = max(0, paid - expected)
            applied_paid_fen += applied
            unpaid_fen += unpaid
            overpaid_fen += overpaid
            if st == "OVERDUE":
                overdue_fen += unpaid

    # Hard Accounting Identities (PRD 4.6.2)
    assert applied_paid_fen + unpaid_fen == receivable_fen, (
        f"Identity 1 failed: {applied_paid_fen} + {unpaid_fen} != {receivable_fen}"
    )
    assert total_paid_fen == applied_paid_fen + overpaid_fen + pending_verify_paid_fen, (
        f"Identity 2 failed: {total_paid_fen} != {applied_paid_fen} + {overpaid_fen} + {pending_verify_paid_fen}"
    )

    if receivable_fen == 0:
        bp = None
        display = "—"
    else:
        # Exact Half-Up integer rounding to basis points (0.01%)
        bp = (applied_paid_fen * 10000 * 2 + receivable_fen) // (2 * receivable_fen)
        display = f"{bp // 100}.{bp % 100:02d}%"

    return {
        "totalRecords": total_records,
        "countableRecords": countable_records,
        "receivableFen": receivable_fen,
        "appliedPaidFen": applied_paid_fen,
        "unpaidFen": unpaid_fen,
        "overpaidFen": overpaid_fen,
        "overdueFen": overdue_fen,
        "pendingVerifyCount": pending_verify_count,
        "pendingVerifyPaidFen": pending_verify_paid_fen,
        "tbdCount": tbd_count,
        "totalPaidFen": total_paid_fen,
        "collectionRateBasisPoints": bp,
        "collectionRateDisplay": display,
    }


def evaluate_workbench_reminder(
    today: str,
    reminder_lead_days: int,
    membership_status: str,
    assessment: dict,
    communications: list,
):
    none_res = {
        "bucket": "NONE",
        "reasonCode": None,
        "priorityLevel": None,
        "reminderDate": None,
    }
    if membership_status != "NORMAL":
        return none_res

    st_res = compute_dues_status(
        assessment["isPendingVerify"],
        assessment["expectedAmountFen"],
        assessment["paidAmountFen"],
        assessment["dueDate"],
        assessment["deferredDueDate"],
        today,
    )
    status = st_res["status"]
    eff_due = st_res["effectiveDueDate"]

    if status == "PENDING_VERIFY":
        return {
            "bucket": "PENDING_VERIFY",
            "reasonCode": None,
            "priorityLevel": None,
            "reminderDate": None,
        }
    if status == "TBD":
        return {
            "bucket": "TBD",
            "reasonCode": None,
            "priorityLevel": None,
            "reminderDate": None,
        }
    if status in ("PAID", "OVERPAID", "EXEMPT"):
        return none_res

    # Status in (UNPAID, OVERDUE, DEFERRED): pick latest communication by (commDate DESC, seqNo DESC)
    latest = None
    if communications:
        latest = max(communications, key=lambda c: (c["commDate"], c["seqNo"]))

    if (
        latest is not None
        and latest["replyType"] == "PROMISED_PAY"
        and latest.get("promisedPayDate") is not None
        and latest["promisedPayDate"] < today
    ):
        return {
            "bucket": "ACTION",
            "reasonCode": "PROMISE_OVERDUE",
            "priorityLevel": 1,
            "reminderDate": latest["promisedPayDate"],
        }

    if (
        latest is not None
        and latest.get("nextFollowUpDate") is not None
        and latest["nextFollowUpDate"] <= today
    ):
        return {
            "bucket": "ACTION",
            "reasonCode": "FOLLOW_UP_DUE",
            "priorityLevel": 2,
            "reminderDate": latest["nextFollowUpDate"],
        }

    if eff_due < today:
        return {
            "bucket": "ACTION",
            "reasonCode": "OVERDUE_UNPAID",
            "priorityLevel": 3,
            "reminderDate": eff_due,
        }

    days_until_due = (parse_iso_date(eff_due) - parse_iso_date(today)).days
    if 0 <= days_until_due <= reminder_lead_days:
        return {
            "bucket": "ACTION",
            "reasonCode": "DUE_SOON",
            "priorityLevel": 4,
            "reminderDate": eff_due,
        }

    return none_res


def compute_title_ratio(ratio_divisor: int, counts: dict):
    total_normal = sum(counts.values())
    vice_layer = counts.get("EXEC_VICE_PRESIDENT", 0) + counts.get("VICE_PRESIDENT", 0)
    council_layer = (
        counts.get("PRESIDENT", 0) + vice_layer + counts.get("COUNCIL_MEMBER", 0)
    )
    vice_limit = council_layer // ratio_divisor
    council_limit = total_normal // ratio_divisor
    return {
        "totalNormalMembers": total_normal,
        "viceLayerCount": vice_layer,
        "councilLayerCount": council_layer,
        "viceLayerLimit": vice_limit,
        "councilLayerLimit": council_limit,
        "viceLayerExceeded": vice_layer > vice_limit,
        "councilLayerExceeded": council_layer > council_limit,
    }


def to_half_width(s: str) -> str:
    out = []
    for ch in s:
        code = ord(ch)
        if code == 0x3000:
            out.append(" ")
        elif 0xFF01 <= code <= 0xFF5E:
            out.append(chr(code - 0xFEE0))
        else:
            out.append(ch)
    return "".join(out)


def normalize_unit_name(raw: str) -> str:
    hw = to_half_width(raw)
    no_ws = "".join(ch for ch in hw if not ch.isspace())
    return no_ws.upper()


def strip_org_suffix(normalized: str) -> str:
    for suffix in ORG_SUFFIXES:
        if normalized.endswith(suffix):
            return normalized[: -len(suffix)]
    return normalized


def compare_unit_names(a: str, b: str):
    na = normalize_unit_name(a)
    nb = normalize_unit_name(b)
    if na and na == nb:
        return {"relation": "EXACT_MATCH", "reason": "NORMALIZED_EQUAL"}
    ca = strip_org_suffix(na)
    cb = strip_org_suffix(nb)
    if ca and ca == cb:
        return {"relation": "SUSPECTED_DUPLICATE", "reason": "CORE_EQUAL"}
    shorter_len = min(len(ca), len(cb))
    if shorter_len >= 4 and (ca in cb or cb in ca):
        return {"relation": "SUSPECTED_DUPLICATE", "reason": "CORE_CONTAINS"}
    return {"relation": "NO_MATCH", "reason": None}


def parse_title_whitelist(raw: str, allow_blank: bool):
    trimmed = raw.strip(" \t\r\n\u3000\u00a0")
    if trimmed == "":
        if allow_blank:
            return {"valid": True, "titleCode": None, "normalizedLabel": None}
        return {"valid": False, "titleCode": None, "normalizedLabel": None}
    if trimmed in VALID_TITLES:
        return {
            "valid": True,
            "titleCode": VALID_TITLES[trimmed],
            "normalizedLabel": trimmed,
        }
    return {"valid": False, "titleCode": None, "normalizedLabel": None}


def compute_missing_info(inp: dict):
    missing = []
    if not (inp.get("primaryOrgUnitTypeCode") or "").strip():
        missing.append("PRIMARY_ORG_UNIT_TYPE")
    if not (inp.get("primaryOrgIndustryCode") or "").strip():
        missing.append("PRIMARY_ORG_INDUSTRY")
    if not (inp.get("joinedAt") or "").strip():
        missing.append("JOINED_AT")
    if not (inp.get("archiveNo") or "").strip(" \t\r\n\u3000"):
        missing.append("ARCHIVE_NO")
    if not inp.get("hasCurrentTitle"):
        missing.append("CURRENT_TITLE")
    if inp.get("ningxiaOriginResult") == "PENDING":
        missing.append("QUAL_NINGXIA_ORIGIN")
    if inp.get("tianjinEnterpriseResult") == "PENDING":
        missing.append("QUAL_TIANJIN_ENTERPRISE")
    return {"missingCount": len(missing), "missingFields": missing}


def sanitize_excel_text(value: str) -> str:
    if not value:
        return value
    stripped_spaces = value.lstrip(" ")
    if value[0] in ("=", "+", "-", "@", "\t", "\r") or (
        stripped_spaces and stripped_spaces[0] in ("=", "+", "-", "@")
    ):
        return "'" + value
    return value


def is_sensitive_header(header: str, keywords: list) -> bool:
    h = header.strip()
    return any(kw in h for kw in keywords)


def verify_all():
    total = 0
    failures = []

    def check(suite: str, case_id: str, actual, expected):
        nonlocal total
        total += 1
        if actual != expected:
            failures.append(
                f"[{suite}/{case_id}] MISMATCH:\n  actual  ={actual}\n  expected={expected}"
            )

    # 1. dues-status
    data = json.loads((GOLDEN_DIR / "dues-status.golden.json").read_text("utf-8"))
    for c in data["cases"]:
        inp = c["input"]
        actual = compute_dues_status(
            inp["isPendingVerify"],
            inp["expectedAmountFen"],
            inp["paidAmountFen"],
            inp["dueDate"],
            inp["deferredDueDate"],
            inp["today"],
        )
        check("dues-status", c["id"], actual, c["expected"])

    # 2. dues-summary
    data = json.loads((GOLDEN_DIR / "dues-summary.golden.json").read_text("utf-8"))
    for c in data["cases"]:
        actual = compute_dues_summary(c["input"]["today"], c["input"]["records"])
        check("dues-summary", c["id"], actual, c["expected"])

    # 3. workbench-reminders
    data = json.loads(
        (GOLDEN_DIR / "workbench-reminders.golden.json").read_text("utf-8")
    )
    for c in data["cases"]:
        inp = c["input"]
        actual = evaluate_workbench_reminder(
            inp["today"],
            inp["reminderLeadDays"],
            inp["membershipStatus"],
            inp["assessment"],
            inp["communications"],
        )
        check("workbench-reminders", c["id"], actual, c["expected"])
    sc = data["sortingCase"]
    sorted_ids = [
        item["assessmentId"]
        for item in sorted(
            sc["items"],
            key=lambda x: (x["reminderDate"], x["priorityLevel"], x["assessmentId"]),
        )
    ]
    check("workbench-reminders", sc["id"], sorted_ids, sc["expectedOrder"])

    # 4. title-ratio
    data = json.loads((GOLDEN_DIR / "title-ratio.golden.json").read_text("utf-8"))
    for c in data["cases"]:
        inp = c["input"]
        if "membersList" in inp:
            counts = {}
            for m in inp["membersList"]:
                if m["membershipStatus"] == "NORMAL":
                    k = m["titleCode"] or "NONE"
                    counts[k] = counts.get(k, 0) + 1
        else:
            counts = inp["normalCounts"]
        actual = compute_title_ratio(inp["ratioDivisor"], counts)
        check("title-ratio", c["id"], actual, c["expected"])

    # 5. org-dedup
    data = json.loads((GOLDEN_DIR / "org-dedup.golden.json").read_text("utf-8"))
    for c in data["normalizationCases"]:
        norm = normalize_unit_name(c["input"])
        core = strip_org_suffix(norm)
        check(
            "org-dedup-norm",
            c["id"],
            {"normalized": norm, "core": core},
            {
                "normalized": c["expectedNormalized"],
                "core": c["expectedCore"],
            },
        )
    for c in data["comparisonCases"]:
        actual = compare_unit_names(c["input"]["a"], c["input"]["b"])
        check("org-dedup-cmp", c["id"], actual, c["expected"])

    # 6. title-whitelist
    data = json.loads((GOLDEN_DIR / "title-whitelist.golden.json").read_text("utf-8"))
    for c in data["cases"]:
        actual = parse_title_whitelist(c["input"]["raw"], c["input"]["allowBlank"])
        check("title-whitelist", c["id"], actual, c["expected"])

    # 7. missing-info
    data = json.loads((GOLDEN_DIR / "missing-info.golden.json").read_text("utf-8"))
    for c in data["cases"]:
        actual = compute_missing_info(c["input"])
        check("missing-info", c["id"], actual, c["expected"])

    # 8. excel-sanitize
    data = json.loads((GOLDEN_DIR / "excel-sanitize.golden.json").read_text("utf-8"))
    for c in data["formulaSanitizeCases"]:
        check(
            "excel-formula",
            c["id"],
            sanitize_excel_text(c["input"]),
            c["expected"],
        )
    for c in data["sensitiveHeaderCases"]:
        check(
            "excel-sensitive-header",
            c["id"],
            is_sensitive_header(c["header"], c["keywords"]),
            c["expectedIgnored"],
        )

    if failures:
        print(f"FAILED: {len(failures)} / {total} golden assertions failed:")
        for f in failures:
            print(f)
        sys.exit(1)

    print(f"OK: All {total} Golden Data assertions verified across 8 rule suites.")


if __name__ == "__main__":
    verify_all()

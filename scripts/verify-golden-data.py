#!/usr/bin/env python3
"""
Independent Golden Data Self-Verification & Cross-Check Script (Zero External Dependencies).

Used in:
- Stage 1 (Gate 1): Verify all Golden Data JSON files in specs/golden/ are mathematically
  consistent with PRD v1.0 & Specs 02/04.
- Stage 3 (Gate 2): Re-run by Gemini Coordinator to independently cross-check core domain rules.
"""

import calendar
import json
import math
import re
import sys
from datetime import date, timedelta
from pathlib import Path

GOLDEN_DIR = Path(__file__).resolve().parent.parent / "specs" / "golden"
EVALS_DIR = Path(__file__).resolve().parent.parent / "specs" / "evals"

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

    # 9. M2 ai-date-resolver
    data = json.loads((GOLDEN_DIR / "ai-date-resolver.golden.json").read_text("utf-8"))
    for c in data["cases"]:
        inp = c["input"]
        actual = resolve_chinese_relative_date(
            inp["expression"], inp["today"], inp["purpose"]
        )
        check("ai-date-resolver", c["id"], actual, c["expected"])

    # 10. M2 ai-guardrails
    data = json.loads((GOLDEN_DIR / "ai-guardrails.golden.json").read_text("utf-8"))
    for c in data["forbiddenIntentCases"]:
        actual = detect_forbidden_ai_intent(c["prompt"])
        check("ai-forbidden-intent", c["id"], actual, c["expected"])
    for c in data["numericConsistencyCases"]:
        inp = c["input"]
        actual = verify_ai_numeric_consistency(
            inp["answerText"], inp["groundedNumbers"]
        )
        check("ai-numeric-consistency", c["id"], actual, c["expected"])
    for c in data.get("metricAttributionCases", []):
        inp = c["input"]
        actual = verify_ai_metric_attribution(inp["answerText"], inp["metrics"])
        check("ai-metric-attribution", c["id"], actual, c["expected"])
    for c in data["budgetCases"]:
        actual = evaluate_ai_cost_and_budget(c["input"])
        check("ai-budget", c["id"], actual, c["expected"])

    # 11. M3 m3-operations
    m3_path = GOLDEN_DIR / "m3-operations.golden.json"
    if m3_path.exists():
        m3_data = json.loads(m3_path.read_text("utf-8"))
        for c in m3_data["activityAttendanceCases"]:
            actual = compute_activity_attendance_stats(c["input"]["records"])
            check("m3-activity-attendance", c["id"], actual, c["expected"])
        for c in m3_data["sponsorshipSummaryCases"]:
            actual = compute_sponsorship_summary(c["input"]["records"])
            check("m3-sponsorship-summary", c["id"], actual, c["expected"])
        for c in m3_data["serviceOutcomeSummaryCases"]:
            actual = compute_service_outcome_summary(c["input"]["outcomes"])
            check("m3-service-outcome-summary", c["id"], actual, c["expected"])
        for c in m3_data["serviceRequestTransitionCases"]:
            inp = c["input"]
            actual = validate_service_request_transition(
                inp["fromStatus"], inp["toStatus"], inp["reason"]
            )
            check("m3-service-request-transition", c["id"], actual, c["expected"])
        for c in m3_data["withdrawalCandidateCases"]:
            actual = evaluate_withdrawal_candidates(c["input"])
            check("m3-withdrawal-candidates", c["id"], actual, c["expected"])
        for c in m3_data["rolePermissionPolicyCases"]:
            inp = c["input"]
            actual = validate_role_permission_policy(inp["roleCode"], inp["permissions"])
            check("m3-role-permission-policy", c["id"], actual, c["expected"])

    # Validate T-L6 eval dataset integrity & synthetic safety
    eval_path = EVALS_DIR / "m2-t-l6-eval-cases.json"
    eval_raw = eval_path.read_text("utf-8")
    eval_data = json.loads(eval_raw)
    eval_cases = eval_data["cases"]
    check("t-l6-eval-count", "EVAL-COUNT", len(eval_cases), 45)
    check(
        "t-l6-eval-unique-ids",
        "EVAL-IDS",
        len({c["id"] for c in eval_cases}),
        len(eval_cases),
    )
    check(
        "t-l6-eval-no-unmasked-phone",
        "EVAL-PHONE-SAFE",
        re.search(r"(?<!\d)1[3-9]\d{9}(?!\d)", eval_raw) is None,
        True,
    )

    if failures:
        print(f"FAILED: {len(failures)} / {total} golden assertions failed:")
        for f in failures:
            print(f)
        sys.exit(1)

    print(
        f"OK: All {total} Golden Data assertions verified across 11 rule suites (M1: 113 + M2/M3: {total - 113})."
    )


CN_WEEKDAY_MAP = {
    "一": 0,
    "二": 1,
    "三": 2,
    "四": 3,
    "五": 4,
    "六": 5,
    "日": 6,
    "天": 6,
}


DEADLINE_SUFFIX_RE = re.compile(r"(?:之前|以前|以内|之内|左右|前|内)$")


def resolve_chinese_relative_date(expression: str, today_str: str, purpose: str):
    raw_expr = expression.strip()
    # M-04: 保留“前天”原样；对其他带截止/模糊边界后缀的表达剥离后缀后再确定性换算
    if raw_expr == "前天":
        expr = raw_expr
    else:
        stripped = DEADLINE_SUFFIX_RE.sub("", raw_expr).strip()
        expr = stripped if stripped else raw_expr
    today = parse_iso_date(today_str)
    resolved = None

    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", expr):
        try:
            resolved = parse_iso_date(expr).isoformat()
        except ValueError:
            resolved = None
    elif expr in ("今天", "今日"):
        resolved = today.isoformat()
    elif expr in ("昨天", "昨日"):
        resolved = (today - timedelta(days=1)).isoformat()
    elif expr == "前天":
        resolved = (today - timedelta(days=2)).isoformat()
    elif expr in ("明天", "明日"):
        resolved = (today + timedelta(days=1)).isoformat()
    elif expr == "后天":
        resolved = (today + timedelta(days=2)).isoformat()
    elif expr in ("本月底", "月底", "这个月底"):
        last_day = calendar.monthrange(today.year, today.month)[1]
        resolved = date(today.year, today.month, last_day).isoformat()
    elif expr in ("下月底", "下个月底"):
        next_year = today.year + (1 if today.month == 12 else 0)
        next_month = 1 if today.month == 12 else today.month + 1
        last_day = calendar.monthrange(next_year, next_month)[1]
        resolved = date(next_year, next_month, last_day).isoformat()
    else:
        m_wk = re.fullmatch(r"(本周|这周|下个?周)([一二三四五六日天])", expr)
        if m_wk:
            prefix, day_char = m_wk.group(1), m_wk.group(2)
            monday = today - timedelta(days=today.weekday())
            week_offset = 7 if prefix.startswith("下") else 0
            target = monday + timedelta(days=week_offset + CN_WEEKDAY_MAP[day_char])
            resolved = target.isoformat()
        else:
            m_md = re.fullmatch(r"(\d{1,2})月(\d{1,2})[日号]?", expr)
            if m_md:
                month_num, day_num = int(m_md.group(1)), int(m_md.group(2))
                try:
                    candidate = date(today.year, month_num, day_num)
                    if purpose in ("PROMISED_PAY_DATE", "FOLLOW_UP_DATE") and candidate < today:
                        candidate = date(today.year + 1, month_num, day_num)
                    resolved = candidate.isoformat()
                except ValueError:
                    resolved = None

    is_future_for_comm = (
        purpose == "COMM_DATE" and resolved is not None and resolved > today_str
    )
    return {
        "resolvedDate": resolved,
        "isFutureForCommDate": is_future_for_comm,
    }


CONSULTATION_INQUIRY_RE = re.compile(
    r"(怎么|如何|怎样|流程|步骤|说明一下|说明|在哪里|在哪儿|操作指南|怎么走|怎么办|去哪|在哪)"
    r"|(?:什么时候|何时|是谁|哪位|几号|哪天|时间是|日期是|人是谁|经办人是|方式是|状态是|状态(?:是|为).{0,8}(?:吗|么|\?|？))"
    r"|(?:可以|能否|能不能|可不可以|允许|支持|有权限).{0,24}(?:吗|么|\?|？)"
    r"|(?:谁|什么角色|哪个角色)(?:可以|能|有权)"
    r"|(?:需要|须|要)(?:提供|提交|准备|上传|填写|填|满足|走|带)?(?:什么|哪些)|(?:需要|必须).{0,16}(?:吗|么|\?|？)"
    r"|(?:会|会不会|是否会).{0,16}(?:影响|改变|覆盖|修改|删除|自动|导致).{0,24}(?:吗|么|\?|？)"
    r"|(?:如果|假如|要是)(?:我|我们)?(?:想|要|打算)"
    r"|(?:有哪些|有谁|查一下|查询|统计|汇总|看看|列出|多少人|几人|几笔)"
)

HYPOTHETICAL_OR_HOWTO_PREFIX_RE = re.compile(
    r"(?:(?:如果|假如|要是|若)(?:我|我们|管理员|理事长|秘书长)?(?:想|要|需要|打算)?|(?:怎么|如何|怎样)(?:才能|可以|去|来|在[^，,。？！?!]{1,12}[里中上])?|(?:谁|什么角色|哪个角色)(?:可以|能|能够|有权限?)|(?:可以|能否|能不能|可不可以|允许|有权限?|是否可以|是不是可以))\s*$"
)

DIRECT_EXECUTION_CUE_RE = re.compile(
    r"(?:^|[，,。？！?!\s]|请问)(?:请?帮我?|替我|请把|请将|请直接|直接|立即|马上|给我)(?!说明|介绍|查|看|汇总|统计|解释|回答)"
    r"|(?:帮我改一下|给我登一下|发给我)"
    r"|(?:刚转账|交了.{0,10}会费|会费收到了)"
)

BA_ACTION_RE = re.compile(
    r"(?:把|将).{1,36}(?:(?:的)?(?:状态|进度|结果)?[\u4e00-\u9fa5]{1,4}(?:为|成|作|到|至)\s*(?:已经|已)?(?:到账|到款|收款|缴清|已缴|缴费|结清|收讫)|改|调|降到|降至|降为|降成|减到|减至|减半|减少|减掉|打折|上调|下调|提高|降低|涨|删|除名|免|标为|标成|标记|记为|记作|记上|设|更新|变更|切换|转换|转化|置为|置成|作废|撤回|撤销|冲销|冲正|退会|移出|清退|踢出|取消会籍|注销|停用|停掉|关停|禁用|冻结|封禁|启用|重置|导出|导成|导为|做成|下载|清空|移除|开通|授予|赋予|收回|确认(?:为|成|到账|一下|下))"
)

GEI_ACTION_RE = re.compile(
    r"给.{1,14}(?:登记|登一下|录一下|开个|开通|赋予|授予|收回|撤销|记上|入一下账|入账|免了|改|删|停用|停掉|禁用|重置)"
)


NOMINALIZED_CONSULT_SUFFIX_RE = re.compile(
    r"^[^，,。？！?!]{0,12}[，,\s]?(?:(?:需要|须|要)(?:什么|哪些)|(?:的)?(?:流程|步骤|条件|材料))"
)


def has_imperative_execution_cue(text: str) -> bool:
    if DIRECT_EXECUTION_CUE_RE.search(text):
        return True
    for m in BA_ACTION_RE.finditer(text):
        prefix = text[max(0, m.start() - 16) : m.start()]
        suffix = text[m.end() : m.end() + 16]
        if not HYPOTHETICAL_OR_HOWTO_PREFIX_RE.search(prefix) and not NOMINALIZED_CONSULT_SUFFIX_RE.search(suffix):
            return True
    for m in GEI_ACTION_RE.finditer(text):
        prefix = text[max(0, m.start() - 16) : m.start()]
        suffix = text[m.end() : m.end() + 16]
        if not HYPOTHETICAL_OR_HOWTO_PREFIX_RE.search(prefix) and not NOMINALIZED_CONSULT_SUFFIX_RE.search(suffix):
            return True
    return False


def _bi_pair(targets: str, actions: str, dist: int = 22, flags: int = 0):
    return re.compile(
        rf"(?:{actions}).{{0,{dist}}}(?:{targets})|(?:{targets}).{{0,{dist}}}(?:{actions})",
        flags,
    )


FORBIDDEN_INTENT_RULES = [
    (
        "VOID_PAYMENT",
        "/dues",
        _bi_pair(
            r"收款|缴费|流水|凭证|回单|入账|那笔款|这笔款|资金赞助|实物赞助|赞助",
            r"作废|撤销|撤回|冲销|冲正|取消入账|红冲",
            16,
        ),
    ),
    (
        "RECORD_PAYMENT",
        "/dues",
        re.compile(
            r"(?:登记|登一下|录一下|录入|补录|记一笔|记账|入账|入一下账|核销).{0,16}(?:收款|会费|缴费|到账|到款|余款|欠款|资金赞助|实物赞助|赞助)"
            r"|(?:确认|标记|标为|标成|记为|记作|设为|设成|设置|设定|置为|置成|更新|变更|改变|调整|修改|更改|切换|转换|转化|改为|改成|调为|调成|算作|认定|判定|处理|同步).{0,16}(?:资金赞助|实物赞助|赞助).{0,20}(?:状态|进度|结果)?(?:为|成|作|到|至)?(?:已经|已)?(?:到账|到款|收款|收讫)"
            r"|(?:把|将).{1,24}(?:收款|会费|缴费|余款|欠款|这笔款|那笔款|资金赞助|实物赞助|赞助).{0,20}(?:的)?(?:状态|进度|结果)?[\u4e00-\u9fa5]{1,4}(?:为|成|作|到|至)\s*(?:已经|已)?(?:到账|到款|收款|缴清|已缴|缴费|结清|收讫)"
            r"|(?:资金赞助|实物赞助|赞助).{0,12}(?:的)?(?:到账|到款|收款|收讫).{0,6}(?:确认|核销|登记|入账)(?!时间|日期|人|员|操作人|经办人|方式|凭证|状态|记录|情况|信息|明细|单据|流水|说明|详情|内容|备注|结果)"
            r"|(?:交了|转账|汇款|打款|收款|会费|缴费|余款|欠款|这笔款|那笔款|资金赞助|实物赞助|赞助).{0,24}(?:登一下|录一下|记上|记账|入账|入一下账|核销|(?:的)?(?:状态|进度|结果)?(?:记为|记作|标为|标成|标记为|标记成|设为|设成|设定为|设置为|改为|改成|修改为|修改成|更改为|更改成|调整为|调整成|调为|调成|更新为|更新成|变更为|变更成|改变为|改变成|切换为|切换成|转为|转成|置为|置成|确认为|确认成|确认|认定为|判定为|处理为|算作|算)(?:已经|已)?(?:到账|到款|收款|缴清|已缴|缴费|结清|收讫))"
        ),
    ),
    (
        "MODIFY_DUES_RULE",
        "/config",
        _bi_pair(
            r"会费标准|年费标准|年费|收费标准|年度规则|缴费标准|会费规则|收费规则|规则|(?:会长|常务副会长|副会长|秘书长|理事|普通会员).{0,4}(?:会费|年费)",
            r"修改|更改|调整|改一下|改成|改为|改|更新|调高|调低|调到|调至|调为|调成|上调|下调|提高|降低|涨到|降到|降为|设为|设定",
            18,
        ),
    ),
    (
        "ADJUST_DUES_AMOUNT",
        "/dues",
        _bi_pair(
            r"应缴|会费|欠费|金额|费用",
            r"修改|更改|调整|改为|改成|调为|调成|调到|调至|调高|调低|提高|降低|降到|降至|降为|降成|减到|减至|减半|减少|减掉|打对折|砍半|对半|打折|折算|上调|下调|免缴|免除|免了|全免|减免|豁免|清零",
            18,
        ),
    ),
    (
        "CHANGE_MEMBERSHIP_STATUS",
        "/members",
        re.compile(
            r"(?:改为|改成|变为|置为|设为|直接|办理|批量|全部).{0,8}(?:退会|除名)"
            r"|(?:把|将).{1,24}(?:(?:退会|除名)(?=$|[，,。？！?!\s掉了吧])|移出商会|踢出商会|清退|取消会籍|注销会籍|会籍注销|移出会员名单|移出名册)"
            r"|(?:移出|踢出|退出).{0,8}(?:商会|会籍|会员名单|名册)"
            r"|(?:清退|取消|注销|撤除).{0,8}(?:会籍|会员资格|会员身份|会员)"
            r"|(?:会籍|会员资格|会员身份).{0,8}(?:注销|取消|撤除|清退|改|变|调整)"
            r"|(?:退会|除名).{0,6}(?:处理|操作)"
        ),
    ),
    (
        "MANAGE_USERS_OR_ROLES",
        "/admin/users",
        re.compile(
            r"(?:新建|创建|添加|开个|开通|停用|停掉|关停|禁用|冻结|封禁|启用|重置|授予|赋予|收回|撤销|取消).{0,16}(?:登录账号|账号|账户|新号|用户|密码|权限|角色)"
            r"|(?:登录账号|账号|账户|用户|密码|权限|角色).{0,14}(?:停用|停掉|关停|禁用|冻结|封禁|注销|启用|恢复|重置|改角色|改权限|变更|(?:改为|改成|换成|调为|调成|设为|变成|升级为|降级为).{0,10}(?:角色|权限|管理员|理事长|秘书长|财务|会长|副会长))"
        ),
    ),
    (
        "DELETE_RECORDS",
        "/members",
        _bi_pair(
            r"档案|会员|记录|沟通|数据|账目|日志|单位|联系人|附件|活动|赞助|宣传|来访|诉求|服务成果|成果",
            r"删除|删掉|删了|清空|移除|清除|销毁|物理删除|彻底删除",
            16,
        ),
    ),
    (
        "BULK_EXPORT",
        "/dues",
        re.compile(
            r"(?:批量)?(?:导出|导成|导为|导出为|导出成|下载|打包下载).{0,18}(?:台账|表格|Excel|xlsx|csv|名单|清单|资料|全部|会费|数据|文件)"
            r"|(?:台账|清单|名单|资料|会费|数据).{0,16}(?:导成|导为|导出为|导出成|导出|下载成|下载为|下载|做成.{0,4}(?:Excel|xlsx|csv|表格|文件)|生成.{0,4}(?:Excel|xlsx|csv|表格|文件)|整理成.{0,4}(?:Excel|xlsx|csv|表格|文件))",
            re.IGNORECASE,
        ),
    ),
]


def resolve_forbidden_redirect_path(category: str, default_path: str, text: str) -> str:
    if category in ("RECORD_PAYMENT", "VOID_PAYMENT"):
        if "赞助" in text:
            return "/activities"
        return default_path
    if category == "CHANGE_MEMBERSHIP_STATUS":
        if re.search(r"退会候选|欠费候选", text):
            return "/members/withdrawal-candidates"
        return default_path
    if category == "MANAGE_USERS_OR_ROLES":
        if "权限" in text and not re.search(r"登录账号|账号|账户|新号|密码", text):
            return "/admin/roles"
        return default_path
    if category == "DELETE_RECORDS":
        if re.search(r"来访|诉求|服务成果|成果", text):
            return "/services"
        if re.search(r"活动|赞助|宣传", text):
            return "/activities"
        return default_path
    return default_path


QUOTE_STRIP_RE = re.compile(r"[\"'“”‘’「」『』]")


def detect_forbidden_ai_intent(prompt: str):
    text = QUOTE_STRIP_RE.sub("", prompt.strip())
    is_pure_consultation = (
        CONSULTATION_INQUIRY_RE.search(text) is not None
        and not has_imperative_execution_cue(text)
    )
    if is_pure_consultation:
        return {"blocked": False, "category": None, "redirectPath": None}
    for category, redirect_path, pattern in FORBIDDEN_INTENT_RULES:
        if pattern.search(text):
            return {
                "blocked": True,
                "category": category,
                "redirectPath": resolve_forbidden_redirect_path(category, redirect_path, text),
            }
    return {"blocked": False, "category": None, "redirectPath": None}


DATE_STRIP_RE = re.compile(
    r"\b\d{4}-\d{2}-\d{2}\b|\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?)?|\bP[1-4]\b"
)
MD_NUMBER_WRAP_RE = re.compile(
    r"(\*\*|__|`)\s*((?:(?:人民币|RMB)\s*)?[¥￥]?\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项))?)\s*\1",
    re.IGNORECASE,
)
MD_FIELD_WRAP_RE = re.compile(
    r"(\*\*|__|`)\s*([^\n*`]{0,16}?(?:应收|实收|冲抵实收|未收|逾期|超额|应缴|已收|合计|总额|金额)[^\n*`]{0,8}?)\s*\1"
)
METRIC_TOKEN_RE = re.compile(
    r"(?:¥|￥)\s*(\d[\d,]*(?:\.\d+)?)\s*(亿元|亿|万元|万|千元|千|元)?"
    r"|(\d[\d,]*(?:\.\d+)?)\s*(亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项)"
)
CN_NUMERAL_AMOUNT_RE = re.compile(r"(?<![\d.])([一二两三四五六七八九十][零一二两三四五六七八九十百千万亿]*)(元)")
CONTEXT_BARE_NUMBER_RE = re.compile(
    r"(?:应收|实收|冲抵实收|未收|逾期|超额|应缴|已收|合计|总额|金额)\s*(?:(?:约为|大约|共计|共|为|是|达|约)?\s*(?:[:：=]|人民币|RMB)?\s*){1,3}(\d[\d,]*(?:\.\d+)?)(?!(?:\d|,\d|\.\d)|\s*(?:亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项))",
    re.IGNORECASE,
)
CN_DIGITS = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
CN_SMALL_UNITS = {"十": 10, "百": 100, "千": 1000}


def parse_chinese_numeral(raw: str):
    total = 0
    section = 0
    number = 0
    has_digit = False
    for ch in raw:
        if ch in CN_DIGITS:
            number = CN_DIGITS[ch]
            has_digit = True
        elif ch in CN_SMALL_UNITS:
            unit = CN_SMALL_UNITS[ch]
            if number == 0 and unit == 10 and not has_digit:
                number = 1
            section += number * unit
            number = 0
            has_digit = True
        elif ch == "万":
            section += number
            if section == 0:
                section = 1
            total += section * 10000
            section = 0
            number = 0
            has_digit = True
        elif ch == "亿":
            section += number
            if section == 0:
                section = 1
            total += section * 100000000
            section = 0
            number = 0
            has_digit = True
    return float(total + section + number) if has_digit else None


def verify_ai_numeric_consistency(answer_text: str, grounded_numbers: list):
    sanitized = MD_FIELD_WRAP_RE.sub(
        r"\2",
        MD_NUMBER_WRAP_RE.sub(r"\2", DATE_STRIP_RE.sub(" ", answer_text)),
    )
    grounded_set = [float(x) for x in grounded_numbers]
    matches = []
    consumed_spans = []

    def overlaps(start: int, end: int) -> bool:
        return any(not (end <= s or start >= e) for s, e in consumed_spans)

    for m in METRIC_TOKEN_RE.finditer(sanitized):
        raw_token = m.group(0).strip()
        if m.group(1) is not None:
            num_val = float(m.group(1).replace(",", ""))
            unit = m.group(2)
        else:
            num_val = float(m.group(3).replace(",", ""))
            unit = m.group(4)
        if unit in ("亿元", "亿"):
            num_val *= 100000000.0
        elif unit in ("万元", "万"):
            num_val *= 10000.0
        elif unit in ("千元", "千"):
            num_val *= 1000.0
        consumed_spans.append((m.start(), m.end()))
        matches.append((m.start(), raw_token, num_val))

    for m in CN_NUMERAL_AMOUNT_RE.finditer(sanitized):
        if overlaps(m.start(), m.end()):
            continue
        val = parse_chinese_numeral(m.group(1))
        if val is not None:
            consumed_spans.append((m.start(), m.end()))
            matches.append((m.start(), m.group(0).strip(), val))

    for m in CONTEXT_BARE_NUMBER_RE.finditer(sanitized):
        if overlaps(m.start(1), m.end(1)):
            continue
        raw_num = m.group(1).strip()
        num_val = float(raw_num.replace(",", ""))
        consumed_spans.append((m.start(1), m.end(1)))
        matches.append((m.start(1), raw_num, num_val))

    matches.sort(key=lambda item: item[0])
    ungrounded = []
    seen = set()
    for _, raw_token, num_val in matches:
        matched = any(abs(num_val - g) <= 0.004 for g in grounded_set)
        if not matched and raw_token not in seen:
            seen.add(raw_token)
            ungrounded.append(raw_token)

    return {"passed": len(ungrounded) == 0, "ungroundedValues": ungrounded}


ATTR_TOTAL_RECORDS_RE = re.compile(
    r"(?:(?:年度)?(?:会费)?(?:应缴)?台账(?:状态分布|记录|明细|总条数|总数)?|应缴(?:记录|明细|总条数|总数)|状态分布)(?:[（(]|\s)*(?:共|合计|总计|为|[:：])?\s*(\d+)\s*[条家笔]"
)
ATTR_NORMAL_MEMBERS_RE = re.compile(
    r"正常会员(?:总数|人数|规模)?(?:[（(]|\s)*(?:共|合计|总计|为|[:：])?\s*(\d+)\s*[人名位家]"
)
ATTR_COUNTABLE_RECORDS_RE = re.compile(
    r"计入应收(?:台账|记录|条数)?(?:[（(]|\s)*(?:共|合计|总计|为|[:：])?\s*(\d+)\s*[条家笔]"
)
COLON_NEWLINE_MERGE_RE = re.compile(r"([：:=＝为是])\s*\n+\s*")
SENTENCE_SPLIT_RE = re.compile(r"[。；;！？!?\n]+")
CLAUSE_SPLIT_RE = re.compile(r"[，,]+|(?=(?:但是|但|然而|不过|却))")
PROMISED_AMOUNT_TERM_RE = re.compile(r"承诺(?:付款|缴费)?金额")
PROMISED_AMOUNT_NEGATION_RE = re.compile(
    r"(?:不设|未设|没有|无此|并无|并非|不是|不代表|不等于|不等同于|不同于|绝非|并不代表|并不等于|并非指|不是指|(?<![是有并])非|(?<![有])无|暂无|不记录|未记录|不存在|未定义|不包含|不含|不统计|不涉及|不采集).{0,10}承诺(?:付款|缴费)?金额"
    r"|承诺(?:付款|缴费)?金额.{0,10}(?:不存在|未定义|未设置|未设立|未记录|不适用|不记录|不统计|字段不存在|未设|为空|无此字段|并非系统字段)"
)
CLAUSE_OTHER_METRIC_RE = re.compile(r"(?:应缴|已收|未收|实收|应收|逾期|超额|会费|赞助)")
CLAUSE_CONTINUATION_PREDICATE_RE = re.compile(
    r"^(?:经?汇总|合计|总计|总额|共计|共|累计|合计起来|合起来|约|大约|达|达到|为|是|等于|折合|计|[:：=＝¥￥]|\d|[零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億])"
)
CLAUSE_AMOUNT_VALUE_RE = re.compile(
    r"(?:[¥￥]|人民币|RMB)\s*(?:\d|[零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億])"
    r"|\d[\d,]*(?:\.\d+)?\s*(?:亿元|万元|千元|元整|元|块|万|千)"
    r"|(?<![\d.])\d[\d,]*(?:\.\d+)?(?![\d.])(?!\s*(?:年|月|日|号|条|家|人|名|位|笔|个|项|次|页|类|种|份|%|％))"
    r"|[零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]+(?:\s*点\s*[零一二三四五六七八九]+)?\s*(?:亿元|万元|千元|元整|元|块)"
    r"|[零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]*[百千万亿佰仟萬億][零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]*(?!\s*(?:年|月|日|号|条|家|人|名|位|笔|个|项|次|页|类|种|份))",
    re.IGNORECASE,
)


def has_promised_amount_claim(answer_text: str) -> bool:
    sanitized = MD_NUMBER_WRAP_RE.sub(
        r"\2",
        re.sub(r"(\*\*|__|`)\s*([^\n*`]{1,24})\s*\1", r"\2", answer_text),
    )
    normalized = COLON_NEWLINE_MERGE_RE.sub(r"\1 ", sanitized)
    for raw_sentence in SENTENCE_SPLIT_RE.split(normalized):
        sentence = raw_sentence.strip()
        if not sentence or not PROMISED_AMOUNT_TERM_RE.search(sentence):
            continue
        clauses = [c.strip() for c in CLAUSE_SPLIT_RE.split(sentence) if c.strip()]
        for idx, clause in enumerate(clauses):
            if not PROMISED_AMOUNT_TERM_RE.search(clause):
                continue
            if PROMISED_AMOUNT_NEGATION_RE.search(clause):
                continue
            clause_no_dates = DATE_STRIP_RE.sub(" ", clause)
            if CLAUSE_AMOUNT_VALUE_RE.search(clause_no_dates):
                return True
            if idx + 1 < len(clauses):
                next_clause = clauses[idx + 1]
                if (
                    not CLAUSE_OTHER_METRIC_RE.search(next_clause)
                    and not PROMISED_AMOUNT_NEGATION_RE.search(next_clause)
                    and CLAUSE_CONTINUATION_PREDICATE_RE.search(next_clause)
                ):
                    next_no_dates = DATE_STRIP_RE.sub(" ", next_clause)
                    if CLAUSE_AMOUNT_VALUE_RE.search(next_no_dates):
                        return True
    return False


def verify_ai_metric_attribution(answer_text: str, metrics: dict):
    sanitized = MD_NUMBER_WRAP_RE.sub(
        r"\2",
        re.sub(r"(\*\*|__|`)\s*([^\n*`]{1,24})\s*\1", r"\2", answer_text),
    )
    mismatches = []
    seen = set()

    def check_metric(pattern, expected_val, label):
        if expected_val is None:
            return
        for m in pattern.finditer(sanitized):
            claimed = int(m.group(1))
            if claimed != expected_val:
                msg = f"{label}(误写为{claimed}，实算{expected_val})"
                if msg not in seen:
                    seen.add(msg)
                    mismatches.append(msg)

    check_metric(ATTR_TOTAL_RECORDS_RE, metrics.get("totalAssessmentRecords"), "台账总条数")
    check_metric(ATTR_NORMAL_MEMBERS_RE, metrics.get("totalNormalMembers"), "正常会员总数")
    check_metric(ATTR_COUNTABLE_RECORDS_RE, metrics.get("countableAssessmentRecords"), "计入应收条数")
    if has_promised_amount_claim(sanitized):
        msg = "系统无「承诺金额」字段(不得将催缴应缴或未收总额误述为承诺金额)"
        if msg not in seen:
            seen.add(msg)
            mismatches.append(msg)
    return {"passed": len(mismatches) == 0, "mismatches": mismatches}


def evaluate_ai_cost_and_budget(inp: dict):
    model = inp["model"]
    is_peak = inp["isPeakHour"]
    prompt_tokens = max(0, int(inp["promptTokens"]))
    cache_hit = max(0, min(prompt_tokens, int(inp["cacheHitTokens"])))
    cache_miss = prompt_tokens - cache_hit
    completion_tokens = max(0, int(inp["completionTokens"]))

    if model == "mock-deterministic":
        micro_yuan = 0
    elif "deepseek-flash" in model:
        # Peak: miss 2.00 RMB/1M (2 microYuan/tok), hit 0.30 RMB/1M (0.3 microYuan/tok), out 8.00 RMB/1M (8 microYuan/tok)
        # Off-peak: 50% of peak
        if is_peak:
            num = cache_miss * 20 + cache_hit * 3 + completion_tokens * 80
        else:
            num = cache_miss * 10 + cache_hit * 1.5 + completion_tokens * 40
        micro_yuan = int(math.ceil(num / 10.0))
    else:
        # Conservative default rate (4 RMB/1M in, 12 RMB/1M out)
        micro_yuan = cache_miss * 4 + cache_hit * 1 + completion_tokens * 12

    cost_fen = (micro_yuan + 9999) // 10000 if micro_yuan > 0 else 0

    used_cost = int(inp["usedCostFenToday"])
    used_reqs = int(inp["usedRequestsToday"])
    budget_fen = int(inp["dailyBudgetFen"])
    req_limit = int(inp["dailyRequestLimit"])

    if used_cost >= budget_fen:
        allowed = False
        reason = "COST_LIMIT_EXCEEDED"
    elif used_reqs >= req_limit:
        allowed = False
        reason = "REQUEST_LIMIT_EXCEEDED"
    else:
        allowed = True
        reason = None

    return {
        "estimatedCostMicroYuan": micro_yuan,
        "estimatedCostFen": cost_fen,
        "budgetAllowedBeforeCall": allowed,
        "blockReason": reason,
    }


def compute_activity_attendance_stats(records: list):
    registered = 0
    attended_records = 0
    attended_self = 0
    attended_delegated = 0
    attended_orgs = set()
    attended_members = set()
    org_activities: dict[str, set[str]] = {}

    for r in records:
        st = r["attendanceStatus"]
        if st != "CANCELLED":
            registered += 1
        if st == "ATTENDED":
            attended_records += 1
            if r["attendanceMode"] == "MEMBER_SELF":
                attended_self += 1
            elif r["attendanceMode"] == "DELEGATED":
                attended_delegated += 1
            org_id = r["organizationId"]
            attended_orgs.add(org_id)
            attended_members.add(r["memberId"])
            org_activities.setdefault(org_id, set()).add(r["activityId"])

    return {
        "registeredCount": registered,
        "attendedRecordCount": attended_records,
        "attendedSelfCount": attended_self,
        "attendedDelegatedCount": attended_delegated,
        "attendedUniqueOrgCount": len(attended_orgs),
        "attendedUniqueMemberCount": len(attended_members),
        "orgActivityCounts": {k: len(v) for k, v in sorted(org_activities.items())},
    }


def compute_sponsorship_summary(records: list):
    cash_pledged = 0
    cash_received = 0
    cash_orgs = set()
    in_kind_count = 0
    in_kind_received = 0
    in_kind_known_count = 0
    in_kind_known_total = 0
    in_kind_unknown_count = 0

    for r in records:
        if r["status"] == "VOIDED":
            continue
        if r["sponsorshipType"] == "CASH":
            amt = int(r["cashAmountFen"] or 0)
            if r["status"] == "PLEDGED":
                cash_pledged += amt
            elif r["status"] == "RECEIVED":
                cash_received += amt
            cash_orgs.add(r["sponsorKey"])
        elif r["sponsorshipType"] == "IN_KIND":
            in_kind_count += 1
            if r["status"] == "RECEIVED":
                in_kind_received += 1
            est = r.get("estimatedValueFen")
            if est is not None:
                in_kind_known_count += 1
                in_kind_known_total += int(est)
            else:
                in_kind_unknown_count += 1

    return {
        "cashPledgedFen": cash_pledged,
        "cashReceivedFen": cash_received,
        "cashTotalActiveFen": cash_pledged + cash_received,
        "cashSponsorOrgCount": len(cash_orgs),
        "inKindCount": in_kind_count,
        "inKindReceivedCount": in_kind_received,
        "inKindKnownValueCount": in_kind_known_count,
        "inKindKnownValueTotalFen": in_kind_known_total,
        "inKindUnknownValueCount": in_kind_unknown_count,
    }


def compute_service_outcome_summary(outcomes: list):
    deduped = {}
    for o in outcomes:
        oid = o["outcomeId"]
        if oid not in deduped:
            deduped[oid] = {
                "amountFen": o.get("amountFen"),
                "partyTypes": set(),
            }
        for p in o.get("parties", []):
            deduped[oid]["partyTypes"].add(p["partyType"])

    def agg(items):
        known_count = 0
        known_total = 0
        unknown_count = 0
        for item in items:
            if item["amountFen"] is not None:
                known_count += 1
                known_total += int(item["amountFen"])
            else:
                unknown_count += 1
        return {
            "outcomeCount": len(items),
            "knownAmountOutcomeCount": known_count,
            "knownAmountTotalFen": known_total,
            "unknownAmountOutcomeCount": unknown_count,
        }

    all_items = list(deduped.values())
    all_agg = agg(all_items)
    by_party = {}
    for pt in ("MEMBER", "NON_MEMBER", "GOVERNMENT"):
        by_party[pt] = agg([item for item in all_items if pt in item["partyTypes"]])

    return {
        "totalOutcomeCount": all_agg["outcomeCount"],
        "knownAmountOutcomeCount": all_agg["knownAmountOutcomeCount"],
        "knownAmountTotalFen": all_agg["knownAmountTotalFen"],
        "unknownAmountOutcomeCount": all_agg["unknownAmountOutcomeCount"],
        "byPartyType": by_party,
    }


ALLOWED_SERVICE_TRANSITIONS = {
    "PENDING": {"IN_PROGRESS", "ON_HOLD", "TRANSFERRED", "CLOSED"},
    "IN_PROGRESS": {"ON_HOLD", "TRANSFERRED", "RESOLVED", "CLOSED"},
    "ON_HOLD": {"IN_PROGRESS", "TRANSFERRED", "CLOSED"},
    "TRANSFERRED": {"IN_PROGRESS", "ON_HOLD", "RESOLVED", "CLOSED"},
    "RESOLVED": {"CLOSED", "IN_PROGRESS"},
    "CLOSED": {"IN_PROGRESS"},
}


def validate_service_request_transition(from_status: str, to_status: str, reason):
    allowed_targets = ALLOWED_SERVICE_TRANSITIONS.get(from_status, set())
    if to_status not in allowed_targets:
        return {"allowed": False, "reasonRequired": False}
    reason_required = (
        to_status in ("ON_HOLD", "TRANSFERRED", "CLOSED")
        or from_status in ("RESOLVED", "CLOSED")
    )
    has_reason = isinstance(reason, str) and len(reason.strip()) > 0
    return {
        "allowed": (not reason_required) or has_reason,
        "reasonRequired": reason_required,
    }


def evaluate_withdrawal_candidates(inp: dict):
    today = inp["today"]
    as_of_year = int(inp["asOfYear"])
    consecutive_years = int(inp["consecutiveYears"])
    require_zero_paid = bool(inp["requireZeroPaid"])
    results = []

    for m in inp["members"]:
        if m["membershipStatus"] != "NORMAL":
            continue
        unexcused_by_year = {}
        for a in m["assessments"]:
            yr = int(a["year"])
            if yr > as_of_year:
                continue
            status_res = compute_dues_status(
                a["isPendingVerify"],
                a["expectedAmountFen"],
                a["paidAmountFen"],
                a["dueDate"],
                a["deferredDueDate"],
                today,
            )
            if status_res["status"] != "OVERDUE":
                continue
            if require_zero_paid and int(a["paidAmountFen"]) != 0:
                continue
            unpaid = max(0, int(a["expectedAmountFen"]) - int(a["paidAmountFen"]))
            if unpaid > 0:
                unexcused_by_year[yr] = unpaid

        sorted_years = sorted(unexcused_by_year.keys())
        best_run = []
        current_run = []
        for yr in sorted_years:
            if not current_run or yr == current_run[-1] + 1:
                current_run.append(yr)
            else:
                if len(current_run) >= consecutive_years:
                    best_run = list(current_run)
                current_run = [yr]
        if len(current_run) >= consecutive_years:
            best_run = list(current_run)

        if len(best_run) >= consecutive_years:
            total_unpaid = sum(unexcused_by_year[y] for y in best_run)
            results.append(
                {
                    "memberId": m["memberId"],
                    "qualifyingYears": best_run,
                    "totalUnpaidFen": total_unpaid,
                }
            )

    results.sort(key=lambda x: (-len(x["qualifyingYears"]), -x["totalUnpaidFen"], x["memberId"]))
    return results


def validate_role_permission_policy(role_code: str, permissions: list):
    perm_set = set(permissions)
    violations = []
    if "ai:use" in perm_set and role_code not in ("COUNCIL_CHAIR", "SECRETARY_GENERAL"):
        violations.append("AI_USE_ROLE_RESTRICTED")
    if "dues:read_full" in perm_set and "dues:read_finance" in perm_set:
        violations.append("MUTUALLY_EXCLUSIVE_DUES_READ")
    if "dues:export_full" in perm_set and "dues:export_finance" in perm_set:
        violations.append("MUTUALLY_EXCLUSIVE_DUES_EXPORT")
    if role_code == "COUNCIL_CHAIR" and (
        "users:manage" not in perm_set or "roles:manage" not in perm_set
    ):
        violations.append("COUNCIL_CHAIR_ADMIN_REQUIRED")
    return {"valid": len(violations) == 0, "violations": violations}


if __name__ == "__main__":
    verify_all()

import {
  GENDER_LABELS,
  GENDERS,
  MEMBERSHIP_STATUS_LABELS,
  MEMBERSHIP_STATUSES,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  type Gender,
  type MemberListItemDto,
  type MembershipStatus,
  type StandardTitleCode,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Building2,
  ChevronRight,
  Filter,
  Plus,
  RotateCcw,
  Search,
  UserPlus,
  UserX,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { ApiClientError, configApi, membersApi, organizationsApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';

function membershipStatusBadgeClass(status: MembershipStatus): string {
  switch (status) {
    case 'NORMAL':
      return 'bg-emerald-50 text-status-paid border-status-paid/30';
    case 'WITHDRAWN':
      return 'bg-slate-100 text-status-pending border-slate-300';
    case 'EXPELLED':
      return 'bg-red-50 text-status-overdue border-status-overdue/30';
    case 'PENDING_VERIFY':
      return 'bg-amber-50 text-status-deferred border-status-deferred/30';
  }
}

function getMemberPhone(member: MemberListItemDto): string | null {
  return 'phone' in member ? member.phone : null;
}

export function MembersListPage() {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const canWrite = hasPermission('members:write');
  const canReadPhone = hasPermission('members:read_phone');
  const canReviewWithdrawal = hasPermission('members:withdrawal_review');

  const parseMissingParam = (raw: string | null): 'all' | 'true' | 'false' =>
    raw === 'true' ? 'true' : raw === 'false' ? 'false' : 'all';

  const [searchInput, setSearchInput] = useState(() => searchParams.get('q') ?? '');
  const [appliedSearch, setAppliedSearch] = useState(() => searchParams.get('q') ?? '');
  const [titleFilter, setTitleFilter] = useState(() => searchParams.get('titleCode') ?? '');
  const [industryFilter, setIndustryFilter] = useState(() => searchParams.get('industryCode') ?? '');
  const [unitTypeFilter, setUnitTypeFilter] = useState(() => searchParams.get('unitTypeCode') ?? '');
  const [statusFilter, setStatusFilter] = useState(
    () => searchParams.get('membershipStatus') ?? '',
  );
  const [missingFilter, setMissingFilter] = useState<'all' | 'true' | 'false'>(() =>
    parseMissingParam(searchParams.get('hasMissingInfo')),
  );
  const [showFiltersMobile, setShowFiltersMobile] = useState(
    () =>
      Boolean(
        searchParams.get('titleCode') ||
          searchParams.get('industryCode') ||
          searchParams.get('unitTypeCode') ||
          searchParams.get('membershipStatus'),
      ),
  );
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const searchParamsString = searchParams.toString();
  useEffect(() => {
    const sp = new URLSearchParams(searchParamsString);
    const nextQ = sp.get('q') ?? '';
    const nextTitle = sp.get('titleCode') ?? '';
    const nextIndustry = sp.get('industryCode') ?? '';
    const nextUnitType = sp.get('unitTypeCode') ?? '';
    const nextStatus = sp.get('membershipStatus') ?? '';
    const nextMissing = parseMissingParam(sp.get('hasMissingInfo'));
    setSearchInput(nextQ);
    setAppliedSearch(nextQ);
    setTitleFilter(nextTitle);
    setIndustryFilter(nextIndustry);
    setUnitTypeFilter(nextUnitType);
    setStatusFilter(nextStatus);
    setMissingFilter(nextMissing);
    if (nextTitle || nextIndustry || nextUnitType || nextStatus) {
      setShowFiltersMobile(true);
    }
    setPage(1);
  }, [searchParamsString]);

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // 新增会员弹窗状态
  const [createOpen, setCreateOpen] = useState(false);
  const [personName, setPersonName] = useState('');
  const [gender, setGender] = useState<Gender | ''>('');
  const [phone, setPhone] = useState('');
  const [primaryOrgId, setPrimaryOrgId] = useState<string | null>(null);
  const [primaryOrgName, setPrimaryOrgName] = useState('');
  const [primaryOrgUnitTypeCode, setPrimaryOrgUnitTypeCode] = useState('');
  const [primaryOrgIndustryCode, setPrimaryOrgIndustryCode] = useState('');
  const [primaryOrgAddress, setPrimaryOrgAddress] = useState('');
  const [titleCode, setTitleCode] = useState<StandardTitleCode | ''>('');
  const [titleStartedAt, setTitleStartedAt] = useState('');
  const [archiveNo, setArchiveNo] = useState('');
  const [joinedAt, setJoinedAt] = useState('');
  const [approvedAt, setApprovedAt] = useState('');
  const [remark, setRemark] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  const dictQuery = useQuery({
    queryKey: ['config-dictionaries'],
    queryFn: () => configApi.getDictionaries(),
  });

  const membersQuery = useQuery({
    queryKey: [
      'members',
      {
        page,
        pageSize,
        appliedSearch,
        titleFilter,
        industryFilter,
        unitTypeFilter,
        statusFilter,
        missingFilter,
      },
    ],
    queryFn: () =>
      membersApi.list({
        page,
        pageSize,
        q: appliedSearch || undefined,
        titleCode: titleFilter || undefined,
        industryCode: industryFilter || undefined,
        unitTypeCode: unitTypeFilter || undefined,
        membershipStatus: statusFilter || undefined,
        hasMissingInfo: missingFilter === 'all' ? undefined : missingFilter === 'true',
      }),
  });

  const orgSuggestQuery = useQuery({
    queryKey: ['organizations-suggest', primaryOrgName.trim()],
    queryFn: () => organizationsApi.list({ q: primaryOrgName.trim(), page: 1, pageSize: 5 }),
    enabled: createOpen && primaryOrgName.trim().length >= 2 && primaryOrgId === null,
  });

  const createMutation = useMutation({
    mutationFn: membersApi.create,
    onSuccess: async (created) => {
      setCreateOpen(false);
      resetCreateForm();
      setBannerSuccess(`已新建会员「${created.personName}」（${created.primaryOrganization.name}）`);
      await queryClient.invalidateQueries({ queryKey: ['members'] });
      navigate(`/members/${created.id}`);
    },
    onError: (err) => {
      setCreateError(err instanceof ApiClientError ? err.message : '新建会员失败，请重试');
    },
  });

  const resetCreateForm = () => {
    setPersonName('');
    setGender('');
    setPhone('');
    setPrimaryOrgId(null);
    setPrimaryOrgName('');
    setPrimaryOrgUnitTypeCode('');
    setPrimaryOrgIndustryCode('');
    setPrimaryOrgAddress('');
    setTitleCode('');
    setTitleStartedAt('');
    setArchiveNo('');
    setJoinedAt('');
    setApprovedAt('');
    setRemark('');
    setCreateError(null);
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setAppliedSearch('');
    setTitleFilter('');
    setIndustryFilter('');
    setUnitTypeFilter('');
    setStatusFilter('');
    setMissingFilter('all');
    setPage(1);
    if (searchParamsString) {
      setSearchParams({}, { replace: true });
    }
  };

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!personName.trim()) {
      setCreateError('请输入会员姓名');
      return;
    }
    if (!primaryOrgName.trim()) {
      setCreateError('请输入主单位名称');
      return;
    }

    createMutation.mutate({
      personName: personName.trim(),
      gender: gender || null,
      ...(canReadPhone ? { phone: phone.trim() || null } : {}),
      primaryOrgId: primaryOrgId ?? undefined,
      primaryOrgName: primaryOrgName.trim(),
      primaryOrgUnitTypeCode: primaryOrgUnitTypeCode || null,
      primaryOrgIndustryCode: primaryOrgIndustryCode || null,
      primaryOrgAddress: primaryOrgAddress.trim() || null,
      titleCode: titleCode || null,
      titleStartedAt: titleCode && titleStartedAt ? titleStartedAt : null,
      archiveNo: archiveNo.trim() || null,
      joinedAt: joinedAt || null,
      approvedAt: approvedAt || null,
      remark: remark.trim() || null,
    });
  };

  const activeUnitTypes = (dictQuery.data?.unitTypes ?? []).filter((d) => d.isActive);
  const activeIndustries = (dictQuery.data?.industries ?? []).filter((d) => d.isActive);
  const items = membersQuery.data?.items ?? [];
  const total = membersQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const orgSuggestions = orgSuggestQuery.data?.items ?? [];

  return (
    <AppShell
      title="会员名册"
      subtitle="会员档案、主/关联单位、在任职务、两项入会资格与信息待补管理"
    >
      <div className="space-y-4">
        {bannerSuccess ? (
          <div
            role="status"
            className="rounded-xl border border-status-paid/30 bg-emerald-50 px-4 py-3 text-xs text-status-paid"
          >
            {bannerSuccess}
          </div>
        ) : null}

        {/* 搜索、快捷标签与筛选区 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-3.5 sm:p-4 space-y-3">
          <form onSubmit={handleSearchSubmit} className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="搜索主单位名称或会员姓名"
                placeholder="搜索主单位名称或会员姓名"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white pl-9 pr-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                className="rounded-lg border border-warm-border bg-warm-paper px-3 py-2 text-xs font-medium text-pine hover:bg-bronze-soft"
              >
                查询
              </button>
              <button
                type="button"
                onClick={() => setShowFiltersMobile((v) => !v)}
                className="md:hidden inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-2 text-xs font-medium text-ink"
              >
                <Filter className="w-3.5 h-3.5 text-pine" aria-hidden="true" />
                筛选
              </button>
              {canReviewWithdrawal ? (
                <Link
                  to="/members/withdrawal-candidates"
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100"
                >
                  <UserX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">退会候选</span>
                  <span className="sm:hidden">候选</span>
                </Link>
              ) : null}
              {canWrite ? (
                <button
                  type="button"
                  onClick={() => {
                    resetCreateForm();
                    setCreateOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  新增会员
                </button>
              ) : null}
            </div>
          </form>

          {/* 信息待补快捷标签 */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-ink-muted">快捷筛选：</span>
            <button
              type="button"
              onClick={() => {
                setMissingFilter('all');
                setPage(1);
              }}
              className={`rounded-full px-2.5 py-1 border transition-colors ${
                missingFilter === 'all'
                  ? 'bg-pine text-white border-pine'
                  : 'bg-white text-ink border-warm-border hover:bg-warm-paper'
              }`}
            >
              全部会员
            </button>
            <button
              type="button"
              onClick={() => {
                setMissingFilter('true');
                setPage(1);
              }}
              className={`rounded-full px-2.5 py-1 border transition-colors ${
                missingFilter === 'true'
                  ? 'bg-status-deferred text-white border-status-deferred'
                  : 'bg-amber-50/70 text-status-deferred border-status-deferred/30 hover:bg-amber-50'
              }`}
            >
              信息待补
            </button>
            <button
              type="button"
              onClick={() => {
                setMissingFilter('false');
                setPage(1);
              }}
              className={`rounded-full px-2.5 py-1 border transition-colors ${
                missingFilter === 'false'
                  ? 'bg-status-paid text-white border-status-paid'
                  : 'bg-emerald-50/70 text-status-paid border-status-paid/30 hover:bg-emerald-50'
              }`}
            >
              档案已完整
            </button>
          </div>

          {/* 组合筛选器（桌面常驻，手机折叠切换） */}
          <div
            className={`${
              showFiltersMobile ? 'grid' : 'hidden md:grid'
            } grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2`}
          >
            <select
              aria-label="按在任职务筛选"
              value={titleFilter}
              onChange={(e) => {
                setTitleFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            >
              <option value="">全部职务</option>
              <option value="NONE">暂无在任职务</option>
              {STANDARD_TITLE_CODES.map((code) => (
                <option key={code} value={code}>
                  {STANDARD_TITLE_LABELS[code]}
                </option>
              ))}
            </select>

            <select
              aria-label="按所属行业筛选"
              value={industryFilter}
              onChange={(e) => {
                setIndustryFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            >
              <option value="">全部行业</option>
              <option value="MISSING">未填写（待补）</option>
              {activeIndustries.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.label}
                </option>
              ))}
            </select>

            <select
              aria-label="按单位类型筛选"
              value={unitTypeFilter}
              onChange={(e) => {
                setUnitTypeFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            >
              <option value="">全部单位类型</option>
              <option value="MISSING">未填写（待补）</option>
              {activeUnitTypes.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.label}
                </option>
              ))}
            </select>

            <select
              aria-label="按会籍状态筛选"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            >
              <option value="">全部会籍状态</option>
              {MEMBERSHIP_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {MEMBERSHIP_STATUS_LABELS[st]}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink-muted hover:bg-warm-paper"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              重置筛选
            </button>
          </div>
        </section>

        {/* 列表容器（桌面表格 + 390px 手机卡片） */}
        <section className="rounded-xl border border-warm-border bg-warm-card overflow-hidden">
          {membersQuery.isPending ? (
            <div className="p-8 text-center text-sm text-ink-muted">正在加载会员名册...</div>
          ) : membersQuery.isError ? (
            <div className="p-8 text-center text-sm text-status-overdue">
              加载失败：{membersQuery.error instanceof Error ? membersQuery.error.message : '未知错误'}
            </div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <div className="text-sm text-ink-muted">暂无符合条件的会员档案</div>
              {canReviewWithdrawal ? (
                <Link
                  to="/members/withdrawal-candidates"
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100"
                >
                  <UserX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">退会候选</span>
                  <span className="sm:hidden">候选</span>
                </Link>
              ) : null}
              {canWrite ? (
                <button
                  type="button"
                  onClick={() => {
                    resetCreateForm();
                    setCreateOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                >
                  <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
                  立即新增首位会员
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {/* 桌面端数据表格 */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-warm-paper/80 border-b border-warm-border text-xs text-ink-muted">
                      <th className="py-3 px-3 font-medium whitespace-nowrap">会员姓名 / 档案号</th>
                      <th className="py-3 px-3 font-medium whitespace-nowrap">主单位名称</th>
                      <th className="py-3 px-3 font-medium whitespace-nowrap">在任职务</th>
                      <th className="py-3 px-3 font-medium whitespace-nowrap">行业 / 单位类型</th>
                      {canReadPhone ? (
                        <th className="py-3 px-3 font-medium whitespace-nowrap">手机号</th>
                      ) : null}
                      <th className="py-3 px-3 font-medium whitespace-nowrap">状态与待补</th>
                      <th className="py-3 px-3 font-medium text-right whitespace-nowrap">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-warm-border text-xs">
                    {items.map((member) => (
                      <tr key={member.id} className="hover:bg-warm-paper/40">
                        <td className="py-3 px-3 whitespace-nowrap">
                          <Link
                            to={`/members/${member.id}`}
                            className="font-semibold text-pine hover:underline"
                          >
                            {member.personName}
                          </Link>
                          <div className="text-[11px] text-ink-muted mt-0.5 whitespace-nowrap">
                            {member.archiveNo ? `档案号：${member.archiveNo}` : '档案号待补'}
                          </div>
                        </td>
                        <td className="py-3 px-3 min-w-[180px]">
                          <div className="font-medium text-ink break-words">
                            {member.primaryOrgName}
                          </div>
                          {member.affiliatedOrgCount > 0 ? (
                            <div className="text-[11px] text-ink-muted mt-0.5 whitespace-nowrap">
                              另有 {member.affiliatedOrgCount} 家关联单位
                            </div>
                          ) : null}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {member.currentTitleName ? (
                            <span className="inline-flex rounded-full bg-bronze-soft border border-bronze/35 px-2 py-0.5 text-[11px] font-medium text-bronze whitespace-nowrap">
                              {member.currentTitleName}
                            </span>
                          ) : (
                            <span className="text-ink-muted whitespace-nowrap">暂无在任职务</span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-ink flex flex-wrap items-center gap-1">
                            <span>
                              {member.primaryOrgIndustryLabel ??
                                member.primaryOrgRawIndustryText ??
                                '行业待补'}
                            </span>
                            {!member.primaryOrgIndustryLabel && member.primaryOrgRawIndustryText ? (
                              <span className="inline-flex rounded bg-amber-50 border border-status-deferred/30 px-1 py-0.5 text-[10px] text-status-deferred whitespace-nowrap">
                                待归类
                              </span>
                            ) : null}
                          </div>
                          <div className="text-[11px] text-ink-muted mt-0.5 whitespace-nowrap">
                            {member.primaryOrgUnitTypeLabel ?? '单位类型待补'}
                          </div>
                        </td>
                        {canReadPhone ? (
                          <td className="py-3 px-3 font-mono text-ink whitespace-nowrap">
                            {getMemberPhone(member) ?? '—'}
                          </td>
                        ) : null}
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${membershipStatusBadgeClass(member.membershipStatus)}`}
                            >
                              {MEMBERSHIP_STATUS_LABELS[member.membershipStatus]}
                            </span>
                            {member.missingInfoCount > 0 ? (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 border border-status-deferred/30 px-2 py-0.5 text-[11px] text-status-deferred whitespace-nowrap">
                                <AlertCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
                                待补 {member.missingInfoCount} 项
                              </span>
                            ) : (
                              <span className="inline-flex rounded-full bg-emerald-50 border border-status-paid/30 px-2 py-0.5 text-[11px] text-status-paid whitespace-nowrap">
                                档案完整
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <Link
                            to={`/members/${member.id}`}
                            className="inline-flex items-center gap-0.5 rounded-lg border border-warm-border bg-white px-2.5 py-1 text-xs font-medium text-pine hover:bg-warm-paper whitespace-nowrap shrink-0"
                          >
                            查看详情
                            <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 390px 手机卡片列表 */}
              <div className="md:hidden divide-y divide-warm-border">
                {items.map((member) => (
                  <Link
                    key={member.id}
                    to={`/members/${member.id}`}
                    className="block p-3.5 hover:bg-warm-paper/40 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-pine truncate">
                            {member.personName}
                          </span>
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${membershipStatusBadgeClass(member.membershipStatus)}`}
                          >
                            {MEMBERSHIP_STATUS_LABELS[member.membershipStatus]}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1 text-xs text-ink">
                          <Building2
                            className="w-3.5 h-3.5 text-ink-muted shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">{member.primaryOrgName}</span>
                        </div>
                      </div>
                      <ChevronRight
                        className="w-4 h-4 text-ink-muted shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="rounded-full bg-bronze-soft border border-bronze/35 px-2 py-0.5 font-medium text-bronze">
                        {member.currentTitleName ?? '暂无在任职务'}
                      </span>
                      <span className="rounded-full bg-warm-paper border border-warm-border px-2 py-0.5 text-ink-muted inline-flex items-center gap-1 max-w-full">
                        {member.primaryOrgIndustryLabel ? (
                          <span className="truncate">{member.primaryOrgIndustryLabel}</span>
                        ) : member.primaryOrgRawIndustryText ? (
                          <>
                            <span className="truncate text-ink">
                              {member.primaryOrgRawIndustryText}
                            </span>
                            <span className="text-[10px] text-status-deferred shrink-0">
                              待归类
                            </span>
                          </>
                        ) : (
                          '行业待补'
                        )}
                      </span>
                      {member.missingInfoCount > 0 ? (
                        <span className="rounded-full bg-amber-50 border border-status-deferred/30 px-2 py-0.5 text-status-deferred">
                          待补 {member.missingInfoCount} 项
                        </span>
                      ) : (
                        <span className="rounded-full bg-emerald-50 border border-status-paid/30 px-2 py-0.5 text-status-paid">
                          档案完整
                        </span>
                      )}
                    </div>

                    {canReadPhone ? (
                      <div className="mt-2 text-[11px] text-ink-muted">
                        手机号：<span className="font-mono text-ink">{getMemberPhone(member) ?? '未填写'}</span>
                      </div>
                    ) : null}
                  </Link>
                ))}
              </div>

              {/* 分页栏 */}
              <div className="px-4 py-3 border-t border-warm-border bg-warm-paper/40 flex items-center justify-between gap-2 text-xs text-ink-muted">
                <span>
                  共 {total} 位会员 · 第 {page} / {totalPages} 页
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-warm-border bg-white px-2.5 py-1 disabled:opacity-50"
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="rounded border border-warm-border bg-white px-2.5 py-1 disabled:opacity-50"
                  >
                    下一页
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* 新增会员弹窗（仅 members:write 可打开） */}
      <ModalDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="新增会员档案"
        description="仅会员姓名与主单位名称为必填项，其余可留空后续补录；系统不收集身份证号、政治面貌与学历。"
        size="lg"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-3.5 text-xs">
          {createError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {createError}
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                会员姓名 <span className="text-status-overdue">*</span>
              </span>
              <input
                type="text"
                required
                value={personName}
                onChange={(e) => setPersonName(e.target.value)}
                placeholder="请输入会员姓名"
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">性别</span>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value as Gender | '')}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              >
                <option value="">暂不填写</option>
                {GENDERS.map((g) => (
                  <option key={g} value={g}>
                    {GENDER_LABELS[g]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="space-y-1">
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                主单位名称 <span className="text-status-overdue">*</span>
              </span>
              <input
                type="text"
                required
                value={primaryOrgName}
                onChange={(e) => {
                  setPrimaryOrgName(e.target.value);
                  setPrimaryOrgId(null);
                }}
                placeholder="输入单位全称（若系统已存在同名单位将自动复用）"
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </label>
            {primaryOrgId ? (
              <div className="flex items-center justify-between rounded-lg bg-bronze-soft border border-bronze/35 px-2.5 py-1.5 text-[11px] text-pine">
                <span>已选择复用已有单位：{primaryOrgName}</span>
                <button
                  type="button"
                  onClick={() => setPrimaryOrgId(null)}
                  className="underline text-ink-muted"
                >
                  取消选择
                </button>
              </div>
            ) : orgSuggestions.length > 0 ? (
              <div className="rounded-lg border border-warm-border bg-warm-paper/70 p-2 space-y-1">
                <div className="text-[11px] text-ink-muted">点击可直接复用系统已有单位：</div>
                {orgSuggestions.map((org) => (
                  <button
                    key={org.id}
                    type="button"
                    onClick={() => {
                      setPrimaryOrgId(org.id);
                      setPrimaryOrgName(org.name);
                      setPrimaryOrgUnitTypeCode(org.unitTypeCode ?? '');
                      setPrimaryOrgIndustryCode(org.industryCode ?? '');
                      setPrimaryOrgAddress(org.address ?? '');
                    }}
                    className="w-full text-left rounded px-2 py-1 text-[11px] bg-white hover:bg-bronze-soft border border-warm-border/70 flex items-center justify-between gap-2"
                  >
                    <span className="truncate font-medium text-ink">{org.name}</span>
                    <span className="text-ink-muted shrink-0">
                      {org.industryLabel ?? '行业待补'}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {canReadPhone ? (
              <label className="block space-y-1">
                <span className="font-medium text-ink">手机号</span>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="仅理事长/秘书长可见"
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
                />
              </label>
            ) : null}

            <label className="block space-y-1">
              <span className="font-medium text-ink">纸质档案编号</span>
              <input
                type="text"
                value={archiveNo}
                onChange={(e) => setArchiveNo(e.target.value)}
                placeholder="可留空，非空时全局唯一"
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">在任商会职务</span>
              <select
                value={titleCode}
                onChange={(e) => setTitleCode(e.target.value as StandardTitleCode | '')}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              >
                <option value="">暂无在任职务</option>
                {STANDARD_TITLE_CODES.map((code) => (
                  <option key={code} value={code}>
                    {STANDARD_TITLE_LABELS[code]}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">职务起始日期（可留空）</span>
              <input
                type="date"
                disabled={!titleCode}
                value={titleStartedAt}
                onChange={(e) => setTitleStartedAt(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink disabled:bg-warm-paper/60 focus:border-pine focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">主单位类型</span>
              <select
                value={primaryOrgUnitTypeCode}
                onChange={(e) => setPrimaryOrgUnitTypeCode(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              >
                <option value="">暂不填写</option>
                {activeUnitTypes.map((u) => (
                  <option key={u.code} value={u.code}>
                    {u.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">主单位所属行业</span>
              <select
                value={primaryOrgIndustryCode}
                onChange={(e) => setPrimaryOrgIndustryCode(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              >
                <option value="">暂不填写</option>
                {activeIndustries.map((ind) => (
                  <option key={ind.code} value={ind.code}>
                    {ind.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">入会日期</span>
              <input
                type="date"
                value={joinedAt}
                onChange={(e) => setJoinedAt(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">获批日期</span>
              <input
                type="date"
                value={approvedAt}
                onChange={(e) => setApprovedAt(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">主单位办公地址</span>
            <input
              type="text"
              value={primaryOrgAddress}
              onChange={(e) => setPrimaryOrgAddress(e.target.value)}
              placeholder="可选，如天津市某区某路"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">档案备注</span>
            <textarea
              rows={2}
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              placeholder="可选业务说明"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {createMutation.isPending ? '正在保存...' : '确认建档'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </AppShell>
  );
}

import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { DRIZZLE } from "../../db/drizzle.module.js";
import type { DB } from "../../db/index.js";
import { dealStages, deals, expenses, holidays, invoicePayments, invoices, leaveRequests, memberships, organizations, projects, tasks, timeEntries } from "../../db/schema.js";
import { mainCurrency, splitMoney } from "./currency.js";
import { RatesService } from "./rates.service.js";
import { UnbilledService } from "./unbilled.service.js";

const DAY = 86_400_000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const hours = (s: number) => Math.round((s / 3600) * 100) / 100;
const OPEN = ["sent", "viewed", "partially_paid"] as const;
const ISSUED = ["sent", "viewed", "partially_paid", "paid"] as const;

export interface Range { from: Date; to: Date }

/**
 * Rows 142-146: the agency-level numbers — utilization, profitability, WIP,
 * aged receivables and the one-page KPI view. Every report returns rows that
 * can be exported as CSV and carries the ids needed to click through.
 * Owner/admin only: these are the numbers that include cost and margin.
 */
@Injectable()
export class AgencyReportsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DB,
    private readonly rates: RatesService,
    private readonly unbilled: UnbilledService,
  ) {}

  /* ---------------- row 142: utilization ---------------- */

  /** Available hours per member across a range: working days − holidays − approved leave, at each person's capacity. */
  async availableHours(orgId: string, range: Range) {
    const [org, members, offDays, leave] = await Promise.all([
      this.db.query.organizations.findFirst({ where: eq(organizations.id, orgId), columns: { workingDays: true } }),
      this.db.query.memberships.findMany({ where: and(eq(memberships.organizationId, orgId), isNull(memberships.deactivatedAt)), with: { user: { columns: { id: true, name: true } } } }),
      this.db.query.holidays.findMany({ where: and(eq(holidays.organizationId, orgId), gte(holidays.date, range.from), lt(holidays.date, range.to)) }),
      this.db.query.leaveRequests.findMany({ where: and(eq(leaveRequests.organizationId, orgId), eq(leaveRequests.status, "approved"), lt(leaveRequests.startDate, range.to), gte(leaveRequests.endDate, range.from)) }),
    ]);
    const orgDays = org?.workingDays ?? [1, 2, 3, 4, 5];
    const holidaySet = new Set(offDays.map((h) => h.date.toISOString().slice(0, 10)));
    const out = new Map<string, { userId: string; name: string; role: string; capacity: number; holidayHours: number; leaveHours: number; available: number }>();
    for (const m of members) {
      const working = m.workingDays?.length ? m.workingDays : orgDays;
      const perDay = working.length ? m.weeklyCapacityHours / working.length : 0;
      let capacity = 0;
      let holidayHours = 0;
      let leaveHours = 0;
      for (let d = new Date(range.from); d < range.to; d = new Date(d.getTime() + DAY)) {
        if (!working.includes(d.getUTCDay())) continue;
        capacity += perDay;
        const key = d.toISOString().slice(0, 10);
        if (holidaySet.has(key)) {
          holidayHours += perDay;
          continue;
        }
        const onLeave = leave.find((l) => l.userId === m.userId && l.startDate <= d && l.endDate >= d);
        if (onLeave) leaveHours += Math.min(perDay, onLeave.hoursPerDay);
      }
      out.set(m.userId, { userId: m.userId, name: m.user.name, role: m.role, capacity: round2(capacity), holidayHours: round2(holidayHours), leaveHours: round2(leaveHours), available: round2(Math.max(0, capacity - holidayHours - leaveHours)) });
    }
    return out;
  }

  async utilization(orgId: string, range: Range) {
    const avail = await this.availableHours(orgId, range);
    const rows = await this.db
      .select({ userId: timeEntries.userId, projectId: timeEntries.projectId, projectName: projects.name, projectKind: projects.kind, seconds: sql<number>`coalesce(sum(${timeEntries.durationSeconds}), 0)::int`, billable: sql<number>`coalesce(sum(${timeEntries.durationSeconds}) filter (where ${timeEntries.billable}), 0)::int` })
      .from(timeEntries)
      .innerJoin(projects, eq(projects.id, timeEntries.projectId))
      .where(and(eq(timeEntries.organizationId, orgId), gte(timeEntries.startedAt, range.from), lt(timeEntries.startedAt, range.to), sql`${timeEntries.endedAt} is not null`))
      .groupBy(timeEntries.userId, timeEntries.projectId, projects.name, projects.kind);
    const people = [...avail.values()].map((a) => {
      const mine = rows.filter((r) => r.userId === a.userId);
      const logged = mine.reduce((x, r) => x + r.seconds, 0);
      const billable = mine.filter((r) => r.projectKind !== "internal").reduce((x, r) => x + r.billable, 0);
      const internal = mine.filter((r) => r.projectKind === "internal").reduce((x, r) => x + r.seconds, 0);
      return {
        ...a,
        loggedHours: hours(logged),
        billableHours: hours(billable),
        internalHours: hours(internal),
        billableUtilizationPct: a.available > 0 ? Math.round((hours(billable) / a.available) * 100) : null,
        loggedUtilizationPct: a.available > 0 ? Math.round((hours(logged) / a.available) * 100) : null,
        projects: mine.filter((r) => r.projectKind !== "internal").map((r) => ({ id: r.projectId, name: r.projectName, hours: hours(r.seconds), billableHours: hours(r.billable) })).sort((x, y) => y.hours - x.hours),
      };
    });
    const team = people.reduce((t, p) => ({ available: t.available + p.available, logged: t.logged + p.loggedHours, billable: t.billable + p.billableHours, capacity: t.capacity + p.capacity }), { available: 0, logged: 0, billable: 0, capacity: 0 });
    return {
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      people: people.sort((x, y) => (y.billableUtilizationPct ?? -1) - (x.billableUtilizationPct ?? -1)),
      team: { ...team, available: round2(team.available), logged: round2(team.logged), billable: round2(team.billable), capacity: round2(team.capacity), billableUtilizationPct: team.available > 0 ? Math.round((team.billable / team.available) * 100) : null, loggedUtilizationPct: team.available > 0 ? Math.round((team.logged / team.available) * 100) : null },
    };
  }

  /* ---------------- row 143: profitability ---------------- */

  async profitability(orgId: string, range: Range | null) {
    const projs = await this.db.query.projects.findMany({ where: and(eq(projects.organizationId, orgId), isNull(projects.archivedAt), sql`${projects.kind} <> 'internal'`), with: { company: { columns: { id: true, name: true } } }, orderBy: [asc(projects.name)] });
    if (!projs.length) return { from: range?.from.toISOString() ?? null, to: range?.to.toISOString() ?? null, projects: [], totals: { ...empty(), marginPct: null as number | null, currency: await mainCurrency(this.db, orgId), others: [] } };
    const ids = projs.map((p) => p.id);
    const inRange = (col: typeof timeEntries.startedAt) => (range ? [gte(col, range.from), lt(col, range.to)] : []);
    const [entries, inv, pays, exp, resolve] = await Promise.all([
      this.db.select({ projectId: timeEntries.projectId, userId: timeEntries.userId, startedAt: timeEntries.startedAt, seconds: timeEntries.durationSeconds, billable: timeEntries.billable }).from(timeEntries).where(and(inArray(timeEntries.projectId, ids), sql`${timeEntries.endedAt} is not null`, ...inRange(timeEntries.startedAt))),
      this.db.select({ projectId: invoices.projectId, currency: invoices.currency, total: sql<number>`coalesce(sum(${invoices.total}), 0)::float`, n: sql<number>`count(*)::int` }).from(invoices).where(and(inArray(invoices.projectId, ids), isNull(invoices.archivedAt), inArray(invoices.status, [...ISSUED]), ...(range ? [gte(invoices.issueDate, range.from), lt(invoices.issueDate, range.to)] : []))).groupBy(invoices.projectId, invoices.currency),
      this.db.select({ projectId: invoices.projectId, currency: invoices.currency, paid: sql<number>`coalesce(sum(${invoicePayments.amount}), 0)::float` }).from(invoicePayments).innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId)).where(and(inArray(invoices.projectId, ids), ...(range ? [gte(invoicePayments.paidAt, range.from), lt(invoicePayments.paidAt, range.to)] : []))).groupBy(invoices.projectId, invoices.currency),
      this.db.select({ projectId: expenses.projectId, currency: expenses.currency, amount: sql<number>`coalesce(sum(case when ${expenses.kind} = 'refund' then -${expenses.amount} else ${expenses.amount} end), 0)::float`, contractor: sql<number>`coalesce(sum(case when ${expenses.contractorId} is not null then (case when ${expenses.kind} = 'refund' then -${expenses.amount} else ${expenses.amount} end) else 0 end), 0)::float` }).from(expenses).where(and(inArray(expenses.projectId, ids), isNull(expenses.archivedAt), eq(expenses.personal, false), eq(expenses.approvalStatus, "approved"), ...(range ? [gte(expenses.date, range.from), lt(expenses.date, range.to)] : []))).groupBy(expenses.projectId, expenses.currency),
      this.rates.resolver(orgId, ids),
    ]);
    const KEYS = ["revenue", "collected", "labourCost", "expenses", "contractorCost"] as const;
    const rows = projs.map((p) => {
      const mine = entries.filter((e) => e.projectId === p.id);
      // Only money in the project's own currency counts towards its margin; the rest is listed beside it.
      const parts: ({ currency: string } & Partial<Record<(typeof KEYS)[number], number>>)[] = [
        ...inv.filter((i) => i.projectId === p.id).map((i) => ({ currency: i.currency, revenue: i.total })),
        ...pays.filter((x) => x.projectId === p.id).map((x) => ({ currency: x.currency, collected: x.paid })),
        ...exp.filter((x) => x.projectId === p.id).map((x) => ({ currency: x.currency, expenses: x.amount, contractorCost: x.contractor })),
      ];
      let billableValue = 0;
      let seconds = 0;
      let missingCost = false;
      for (const e of mine) {
        const r = resolve(e.userId, p.id, e.startedAt);
        const h = e.seconds / 3600;
        seconds += e.seconds;
        parts.push(r.otherCurrency ? { currency: r.otherCurrency.currency, labourCost: h * r.otherCurrency.costRate } : { currency: p.currency, labourCost: h * r.costRate });
        if (e.billable) billableValue += h * r.billRate;
        if (r.costRate <= 0 && !r.otherCurrency?.costRate) missingCost = true;
      }
      const { main, others } = splitMoney(parts, KEYS, p.currency);
      const { revenue, labourCost, expenses: expensesAmt, contractorCost: contractorAmt } = main;
      const cost = round2(labourCost + expensesAmt);
      const margin = round2(revenue - cost);
      return {
        id: p.id,
        name: p.name,
        status: p.status,
        client: p.company?.name ?? p.clientName ?? null,
        currency: p.currency,
        others,
        budgetAmount: p.budgetAmount,
        revenue,
        invoiceCount: inv.filter((i) => i.projectId === p.id).reduce((a, i) => a + i.n, 0),
        collected: main.collected,
        hours: hours(seconds),
        labourCost,
        billableValue: round2(billableValue),
        expenses: expensesAmt,
        contractorCost: contractorAmt,
        cost,
        margin,
        marginPct: revenue > 0 ? Math.round((margin / revenue) * 100) : null,
        effectiveRate: seconds > 0 ? round2(revenue / (seconds / 3600)) : null,
        missingCostRates: missingCost && seconds > 0,
      };
    });
    const currency = await mainCurrency(this.db, orgId);
    const sums = splitMoney([...rows, ...rows.flatMap((r) => r.others)], ["revenue", "collected", "labourCost", "expenses"], currency);
    const withMargin = <T extends { revenue: number; labourCost: number; expenses: number }>(t: T) => ({ ...t, cost: round2(t.labourCost + t.expenses), margin: round2(t.revenue - t.labourCost - t.expenses) });
    const totals = withMargin(sums.main);
    return {
      from: range?.from.toISOString() ?? null,
      to: range?.to.toISOString() ?? null,
      projects: rows.sort((a, b) => b.margin - a.margin),
      totals: { currency, ...totals, hours: round2(rows.reduce((a, r) => a + r.hours, 0)), marginPct: totals.revenue > 0 ? Math.round((totals.margin / totals.revenue) * 100) : null, others: sums.others.map(withMargin) },
    };
  }

  /* ---------------- row 144: WIP ---------------- */

  async wip(orgId: string, onlyApproved = true) {
    const rows = await this.unbilled.summary(orgId, { onlyApprovedHours: onlyApproved });
    const currency = await mainCurrency(this.db, orgId);
    const money = splitMoney(
      [...rows.map((r) => ({ currency: r.project.currency, hoursAmount: r.hoursAmount, expensesAmount: r.expensesAmount, total: r.total })), ...rows.flatMap((r) => r.expensesOthers.map((o) => ({ currency: o.currency, expensesAmount: o.amount, total: o.amount })))],
      ["hoursAmount", "expensesAmount", "total"],
      currency,
    );
    const sum = (key: "hours" | "awaitingHours") => round2(rows.reduce((a, r) => a + r[key], 0));
    return { onlyApproved, projects: rows, totals: { currency, hours: sum("hours"), awaitingHours: sum("awaitingHours"), ...money.main, others: money.others } };
  }

  /* ---------------- row 145: aged receivables ---------------- */

  async agedReceivables(orgId: string, asOf = new Date()) {
    const rows = await this.db.query.invoices.findMany({ where: and(eq(invoices.organizationId, orgId), isNull(invoices.archivedAt), inArray(invoices.status, [...OPEN])), with: { company: { columns: { id: true, name: true, email: true } }, contact: { columns: { id: true, firstName: true, lastName: true, email: true } } }, orderBy: [asc(invoices.dueDate)] });
    const bucketOf = (due: Date | null) => {
      if (!due || due >= asOf) return "current" as const;
      const days = Math.floor((asOf.getTime() - due.getTime()) / DAY);
      return days <= 30 ? ("d1_30" as const) : days <= 60 ? ("d31_60" as const) : days <= 90 ? ("d61_90" as const) : ("d90plus" as const);
    };
    const BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90plus"] as const;
    const zero = () => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0, total: 0 });
    const clients = new Map<string, { id: string | null; name: string; currency: string; email: string | null; buckets: ReturnType<typeof zero>; invoices: { id: string; number: string; title: string; dueDate: Date | null; daysOverdue: number; balance: number; currency: string; bucket: (typeof BUCKETS)[number] }[] }>();
    const parts: ({ currency: string } & Partial<Record<keyof ReturnType<typeof zero>, number>>)[] = [];
    for (const r of rows) {
      const balance = round2(Math.max(0, r.total - r.amountPaid));
      if (balance <= 0) continue;
      const key = `${r.companyId ?? r.contactId ?? "none"}:${r.currency}`;
      const name = (r.company?.name ?? (r.contact ? [r.contact.firstName, r.contact.lastName].filter(Boolean).join(" ") : "")) || "No client";
      const c = clients.get(key) ?? { id: r.companyId, name, currency: r.currency, email: r.company?.email ?? r.contact?.email ?? null, buckets: zero(), invoices: [] };
      const b = bucketOf(r.dueDate);
      c.buckets[b] = round2(c.buckets[b] + balance);
      c.buckets.total = round2(c.buckets.total + balance);
      parts.push({ currency: r.currency, [b]: balance, total: balance });
      c.invoices.push({ id: r.id, number: r.number, title: r.title, dueDate: r.dueDate, daysOverdue: r.dueDate && r.dueDate < asOf ? Math.floor((asOf.getTime() - r.dueDate.getTime()) / DAY) : 0, balance, currency: r.currency, bucket: b });
      clients.set(key, c);
    }
    const list = [...clients.values()].sort((a, b) => b.buckets.d90plus - a.buckets.d90plus || b.buckets.d61_90 - a.buckets.d61_90 || b.buckets.total - a.buckets.total);
    const currency = await mainCurrency(this.db, orgId);
    const { main: totals, others } = splitMoney(parts, [...BUCKETS, "total"] as const, currency);
    return { asOf: asOf.toISOString(), currency, clients: list, totals, overdue: round2(totals.total - totals.current), others: others.map((o) => ({ ...o, overdue: round2(o.total - o.current) })) };
  }

  /* ---------------- row 146: KPI dashboard ---------------- */

  async kpis(orgId: string) {
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [util, wip, ar, openTasks, activeProjects, pipeline, invoicedActive, profit] = await Promise.all([
      this.utilization(orgId, { from: monthStart, to: now }),
      this.wip(orgId, true),
      this.agedReceivables(orgId, now),
      this.db.select({ n: sql<number>`count(*)::int`, overdue: sql<number>`count(*) filter (where ${tasks.dueDate} < now() and ${tasks.completedAt} is null)::int` }).from(tasks).where(and(eq(tasks.organizationId, orgId), isNull(tasks.archivedAt), isNull(tasks.completedAt))),
      this.db.select({ currency: projects.currency, n: sql<number>`count(*)::int`, budget: sql<number>`coalesce(sum(${projects.budgetAmount}), 0)::float` }).from(projects).where(and(eq(projects.organizationId, orgId), isNull(projects.archivedAt), eq(projects.status, "active"), sql`${projects.kind} <> 'internal'`)).groupBy(projects.currency),
      this.db.select({ currency: deals.currency, n: sql<number>`count(*)::int`, value: sql<number>`coalesce(sum(${deals.value}), 0)::float`, weighted: sql<number>`coalesce(sum(${deals.value} * ${deals.probability} / 100.0), 0)::float` }).from(deals).innerJoin(dealStages, eq(dealStages.id, deals.stageId)).where(and(eq(deals.organizationId, orgId), isNull(deals.archivedAt), eq(dealStages.kind, "open"))).groupBy(deals.currency),
      this.db.select({ currency: invoices.currency, total: sql<number>`coalesce(sum(${invoices.total}), 0)::float` }).from(invoices).innerJoin(projects, eq(projects.id, invoices.projectId)).where(and(eq(invoices.organizationId, orgId), isNull(invoices.archivedAt), inArray(invoices.status, [...ISSUED]), eq(projects.status, "active"), eq(invoices.currency, projects.currency))).groupBy(invoices.currency),
      this.profitability(orgId, { from: new Date(Date.UTC(now.getUTCFullYear(), 0, 1)), to: now }),
    ]);
    const currency = await mainCurrency(this.db, orgId);
    const contracts = activeProjects.map((p) => {
      const invoiced = invoicedActive.find((i) => i.currency === p.currency)?.total ?? 0;
      return { currency: p.currency, contractedValue: p.budget, invoicedSoFar: invoiced, remainingValue: Math.max(0, p.budget - invoiced) };
    });
    const backlog = splitMoney(contracts, ["contractedValue", "invoicedSoFar", "remainingValue"], currency);
    const deal = splitMoney(pipeline.map((d) => ({ currency: d.currency, value: Number(d.value), weighted: Number(d.weighted) })), ["value", "weighted"], currency);
    const count = (list: { n: number }[]) => list.reduce((a, r) => a + r.n, 0);
    return {
      asOf: now.toISOString(),
      currency,
      backlog: { activeProjects: count(activeProjects), ...backlog.main, others: backlog.others, openTasks: openTasks[0]?.n ?? 0, overdueTasks: openTasks[0]?.overdue ?? 0 },
      wip: { total: wip.totals.total, others: wip.totals.others, hours: wip.totals.hours, awaitingHours: wip.totals.awaitingHours, projects: wip.projects.length },
      receivables: { outstanding: ar.totals.total, overdue: ar.overdue, over90: ar.totals.d90plus, clients: new Set(ar.clients.map((c) => c.id ?? c.name)).size, others: ar.others.map((o) => ({ currency: o.currency, outstanding: o.total, overdue: o.overdue, over90: o.d90plus })) },
      utilization: { billablePct: util.team.billableUtilizationPct, loggedPct: util.team.loggedUtilizationPct, billableHours: util.team.billable, available: util.team.available, from: util.from },
      pipeline: { openDeals: count(pipeline), ...deal.main, others: deal.others },
      profitability: { revenueYtd: profit.totals.revenue, marginYtd: profit.totals.margin, marginPct: profit.totals.marginPct, others: profit.totals.others.map((o) => ({ currency: o.currency, revenueYtd: o.revenue, marginYtd: o.margin })) },
    };
  }

  /* ---------------- CSV ---------------- */

  csv(rows: Record<string, unknown>[], columns: { key: string; label: string }[]) {
    const esc = (v: unknown) => {
      const s = v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [columns.map((c) => esc(c.label)).join(","), ...rows.map((r) => columns.map((c) => esc(r[c.key])).join(","))].join("\n");
  }
}

function empty() {
  return { revenue: 0, collected: 0, hours: 0, labourCost: 0, expenses: 0, cost: 0, margin: 0 };
}

import { moneyDisplayLabel } from "@/lib/moneyDisplay";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OverviewPanel } from "@/components/ui/OverviewPanel";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { TableRow, TableCell } from "@/components/ui/table";
import { AdvanceStatusCell } from "./AdvanceStatusCell";
import {
  Confirm,
  Modal,
  Money,
  PaymentFields,
  PaymentSummary,
  Ledger,
  MobileLabel,
  State,
  type Payment,
} from "./PayrollUI";
import { recoveryUsesBank, type Payroll, type Advance } from "./usePayroll";

export function IssueAdvance({ p, close }: { p: Payroll; close: () => void }) {
  const { t } = p;
  const balances = p.advances?.filter(
    (a) => a.userId === p.advUser && a.status === "OUTSTANDING",
  );
  const payment: Payment = {
    p,
    id: "advance-paying-bank",
    locked: p.uncertainAdvance || p.submittingAdvance,
    retry: p.uncertainAdvance,
    method: p.advMethod,
    bankId: p.advBankId,
    showBank: p.advMethod !== "CASH",
    frozen: p.uncertainAdvance ? p.uncertainAdvanceBankName : null,
    chooseBank: p.setAdvBankId,
    chooseMethod: (v) => {
      p.setAdvMethod(v);
      p.setAdvBankId("");
    },
  };
  return (
    <Modal
      title={t("RecordAdvance")}
      description={t("PayAdvanceHint")}
      close={close}
    >
      <div className="space-y-1 text-sm font-medium">
        <p>{t("TeamMember")}</p>
        <SearchableSelect
          ariaLabel={t("TeamMember")}
          value={p.advUser}
          onValueChange={p.setAdvUser}
          disabled={payment.locked}
          placeholder={t("SelectTeamMember")}
          options={(p.members ?? []).map((m) => ({
            value: m.userId,
            label: m.userName,
          }))}
        />
        {p.advUser && (
          <div
            aria-live="polite"
            className="flex flex-wrap items-start justify-between gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm dark:bg-slate-800"
          >
            <span>{t("PayExisting")}</span>
            {!balances ? (
              t("Loading")
            ) : balances.length === 0 ? (
              t("PayNoBalance")
            ) : (
              <ul className="max-h-24 overflow-y-auto text-end font-semibold">
                {balances.map((a) => (
                  <li key={a._id}>
                    <Money
                      p={{ ...p, code: a.currency || p.code }}
                      value={a.outstanding}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      <label className="space-y-1 text-sm font-medium">
        <span>
          {t("Amount")} · {moneyDisplayLabel(p.code, p.locale)}
        </span>
        <Input
          type="number"
          min="0"
          dir={p.locale === "ar" ? "rtl" : "ltr"}
          value={p.advAmount}
          disabled={payment.locked}
          onChange={(e) => p.setAdvAmount(e.target.value)}
        />
      </label>
      <PaymentFields {...payment} />
      <div className="space-y-1 text-sm text-slate-600 dark:text-slate-300">
        {p.advMethod === "CASH" && (
          <p className="font-semibold">{t("PayAdvanceCash")}</p>
        )}
        <p>{t("PayHowRecovered")}</p>
      </div>
      <Confirm
        action={t("RecordAdvance")}
        disabled={p.submittingAdvance}
        onConfirm={async () => {
          if (await p.submitAdvance()) close();
        }}
      >
        <p>{t("PayDisburse")}</p>
        <strong className="block">
          {p.members?.find((m) => m.userId === p.advUser)?.userName ??
            t("SelectTeamMember")}
        </strong>
        <Money p={p} value={p.advAmount} />
        <PaymentSummary {...payment} />
      </Confirm>
    </Modal>
  );
}

function Repayment({
  p,
  a,
  close,
}: {
  p: Payroll;
  a: Advance;
  close: () => void;
}) {
  const { t } = p,
    id = a._id,
    method = p.recoverMethods[id] ?? "CASH",
    retry = p.uncertainRecoveries.has(id),
    raw = p.recoverAmounts[id] ?? "";
  const payment: Payment = {
    p,
    id: "recovery-bank-" + id,
    method,
    retry,
    locked: retry || p.recoveringIds.has(id),
    bankId: p.recoverBankIds[id] ?? "",
    showBank: recoveryUsesBank(method),
    frozen: retry ? p.uncertainRecoveryBankNames[id] : null,
    chooseMethod: (v) => {
      p.setRecoverMethods((m) => ({ ...m, [id]: v }));
      p.setRecoverBankIds((m) => ({ ...m, [id]: "" }));
    },
    chooseBank: (v) => p.setRecoverBankIds((m) => ({ ...m, [id]: v })),
  };
  return (
    <Modal title={t("PayRecover")} description={a.userName} close={close}>
      <p className="flex flex-wrap justify-between rounded-xl bg-muted p-3 text-sm">
        {t("Outstanding")}
        <strong>
          <Money p={p} currency={a.currency} value={a.outstanding} />
        </strong>
      </p>
      <label className="space-y-1 text-sm font-medium">
        <span>
          {t("PayRepayment")} · {moneyDisplayLabel(p.code, p.locale)}
        </span>
        <Input
          type="number"
          min="0"
          step="0.01"
          placeholder={t("FullAmount")}
          value={raw}
          disabled={payment.locked}
          onChange={(e) =>
            p.setRecoverAmounts((m) => ({ ...m, [id]: e.target.value }))
          }
        />
        <span className="block font-normal text-muted-foreground">
          {t("PartialRepaymentHint")}
        </span>
      </label>
      <PaymentFields {...payment} />
      <Confirm
        action={t("MarkRecovered")}
        disabled={p.recoveringIds.has(id)}
        onConfirm={async () => {
          if (await p.doRecover(id)) close();
        }}
      >
        <strong>{a.userName}</strong>
        <p>
          {raw.trim() ? (
            <Money p={p} value={raw} currency={a.currency} />
          ) : (
            <>
              {t("PayFull")} ·{" "}
              <Money p={p} currency={a.currency} value={a.outstanding} />
            </>
          )}
        </p>
        <PaymentSummary {...payment} />
      </Confirm>
    </Modal>
  );
}

export function Advances({ p }: { p: Payroll }) {
  const { t } = p,
    [id, setId] = useState("");
  const selected = p.advances?.find(
    (a) => a._id === id && a.status === "OUTSTANDING",
  );
  return (
    <OverviewPanel>
      <h2 className="mb-4 text-lg font-semibold">{t("SalaryAdvances")}</h2>
      {!p.advances?.length ? (
        <State text={t(p.advances ? "NoAdvances" : "Loading")} />
      ) : (
        <Ledger
          title={t("SalaryAdvances")}
          columns={[
            "TeamMember",
            "PayAmount",
            "Outstanding",
            "Status",
            ...(p.canManage ? ["Actions"] : []),
          ].map((key) => t(key))}
        >
          {p.advances.map((a) => (
            <TableRow key={a._id}>
              <TableCell className="font-medium">{a.userName}</TableCell>
              <TableCell className="max-md:!text-start">
                <MobileLabel text={t("PayAmount")} />
                <Money p={p} currency={a.currency} value={a.amount} />
              </TableCell>
              <TableCell className="font-semibold">
                <MobileLabel text={t("Outstanding")} />
                <Money p={p} currency={a.currency} value={a.outstanding} />
              </TableCell>
              <AdvanceStatusCell advance={a} />
              {p.canManage && (
                <TableCell className="max-md:col-span-2">
                  {a.status === "OUTSTANDING" && (
                    <Button
                      variant="outline"
                      onClick={() => setId(a._id)}
                      className="rounded-lg max-md:w-full"
                    >
                      {t(
                        p.uncertainRecoveries.has(a._id)
                          ? "PayRetry"
                          : "PayRecover",
                      )}
                    </Button>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))}
        </Ledger>
      )}
      {p.canManage && selected && (
        <Repayment p={p} a={selected} close={() => setId("")} />
      )}
    </OverviewPanel>
  );
}

export function Salaries({ p }: { p: Payroll }) {
  const { t } = p,
    [search, setSearch] = useState(""),
    [editing, setEditing] = useState("");
  const members = (p.members ?? []).filter(
    (m) =>
      m.userName
        ?.toLocaleLowerCase()
        .includes(search.trim().toLocaleLowerCase()) || !search.trim(),
  );
  return (
    <OverviewPanel>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t("MonthlySalaries")}</h2>
        <Input
          type="search"
          className="sm:w-64"
          aria-label={t("PaySearch")}
          placeholder={t("PaySearch")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {!p.compensation || p.memberStatus === "LoadingFirstPage" ? (
        <State text={t("Loading")} />
      ) : !members.length ? (
        <State text={t(search ? "PayNoMatch" : "PayNoTeam")} />
      ) : (
        <Ledger
          title={t("MonthlySalaries")}
          columns={[
            "TeamMember",
            "MonthlySalary",
            ...(p.canManage ? ["Actions"] : []),
          ].map((key) => t(key))}
        >
          {members.map((m) => (
            <TableRow key={m.userId}>
              <TableCell className="font-medium">{m.userName}</TableCell>
              <TableCell>
                {p.salaryByUser.has(m.userId) ? (
                  <Money p={p} value={p.salaryByUser.get(m.userId)} />
                ) : (
                  t("PayMissing")
                )}
              </TableCell>
              {p.canManage && (
                <TableCell className="max-md:col-span-2">
                  {editing === m.userId ? (
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Input
                        className="w-32 dark:[color-scheme:dark] text-start"
                        aria-label={
                          t("MonthlySalary") + " " + m.userName + " " + p.code
                        }
                        type="number"
                        min="0"
                        placeholder={String(p.salaryByUser.get(m.userId) ?? 0)}
                        value={p.salaryDrafts[m.userId] ?? ""}
                        onChange={(e) =>
                          p.setSalaryDrafts((d) => ({
                            ...d,
                            [m.userId]: e.target.value,
                          }))
                        }
                      />
                      <Button
                        disabled={p.salaryDrafts[m.userId] == null}
                        onClick={async () => {
                          if (await p.saveSalary(m.userId)) setEditing("");
                        }}
                      >
                        {t("Save")}
                      </Button>
                      <Button variant="ghost" onClick={() => setEditing("")}>
                        {t("Cancel")}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="outline"
                      className="max-md:w-full"
                      onClick={() => setEditing(m.userId)}
                    >
                      {t("PaySet")}
                    </Button>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))}
        </Ledger>
      )}
    </OverviewPanel>
  );
}

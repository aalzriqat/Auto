import { defineBilingualMessages } from "../../defineBilingualMessages";

/**
 * SCRUM-1068: the deal screen for settling the payment owed to the finance company by set-off (request, approve,
 * cancel, void), the receipt figure after a set-off (D6) and the truthful set-off wording (D11). The server's
 * refusals live in `financeSetOff.ts` under `ServerError_<code>`.
 */
export const financeSetOffScreenMessages = defineBilingualMessages({
  // --- offer -------------------------------------------------------------------------------------------------
  SetOffOfferTitle: ["The finance company pays only the net amount?", "شركة التمويل تحوّل الصافي فقط؟"],
  SetOffOfferBody: [
    "The payment owed to the finance company can be settled against what the company owes the dealership, without cash. One person requests it and a different person approves it.",
    "يمكن تسوية الدفعة المستحقة لشركة التمويل مقابل ما تدين به شركة التمويل للمعرض، دون دفع نقدي. يطلبها شخص ويعتمدها شخص آخر.",
  ],
  SetOffRequestAction: ["Request set-off", "طلب مقاصة"],
  SetOffRequestTitle: ["Request a set-off with the finance company", "طلب مقاصة مع شركة التمويل"],
  SetOffRequestDesc: [
    "No cash moves and nothing is posted until a different person approves. The finance company then remits the net amount.",
    "لا يُدفع أي نقد ولا يُرحَّل شيء قبل أن يعتمدها شخص آخر. بعدها تحوّل شركة التمويل المبلغ الصافي.",
  ],
  SetOffOwedToCompany: ["Owed to the finance company (deposit and contribution)", "المستحق لشركة التمويل (العربون والمساهمة)"],
  SetOffOwedByCompany: ["Owed by the finance company (purchase amount)", "المستحق على شركة التمويل (مبلغ الشراء)"],
  SetOffNetAfter: ["The finance company then remits", "تحوّل شركة التمويل بعد المقاصة"],
  SetOffAdviceLabel: ["Settlement advice reference", "مرجع إشعار التسوية"],
  SetOffAdviceHelp: [
    "The finance company's document that states the net funding.",
    "مستند شركة التمويل الذي يذكر صافي التمويل.",
  ],
  SetOffReasonLabel: ["Reason", "السبب"],
  SetOffRequestConfirm: ["Send for approval", "إرسال للاعتماد"],
  SetOffRequestedSuccess: [
    "Set-off requested. A different person approves it.",
    "تم طلب المقاصة. يعتمدها شخص آخر.",
  ],
  // --- pending -----------------------------------------------------------------------------------------------
  SetOffPendingTitle: ["Set-off waiting for approval", "مقاصة بانتظار الاعتماد"],
  SetOffAmountLabel: ["Set off", "مبلغ المقاصة"],
  SetOffRequestedBy: ["Requested by", "مقدّم الطلب"],
  SetOffRequestedAt: ["Requested on", "تاريخ الطلب"],
  SetOffAdviceShort: ["Settlement advice", "إشعار التسوية"],
  SetOffRequesterUnknown: ["Unknown user", "مستخدم غير معروف"],
  SetOffApproveAction: ["Review and approve", "مراجعة واعتماد"],
  SetOffApproveTitle: ["Approve the set-off", "اعتماد المقاصة"],
  SetOffApproveDesc: [
    "Approving posts the set-off now: what the dealership owes the finance company is settled against what the company owes. No cash moves. It can be voided later, before the finance company's payment is confirmed.",
    "الاعتماد يرحّل المقاصة الآن: تُسوّى الدفعة المستحقة لشركة التمويل مقابل ما تدين به شركة التمويل للمعرض. لا يُدفع أي نقد. يمكن إلغاؤها لاحقاً قبل تأكيد دفعة شركة التمويل.",
  ],
  SetOffApproveConfirm: ["Approve and post", "اعتماد وترحيل"],
  SetOffApprovedSuccess: ["Set-off approved and posted", "تم اعتماد المقاصة وترحيلها"],
  SetOffOwnRequestNote: [
    "You requested this set-off, so a different person approves it.",
    "أنت من طلب هذه المقاصة، لذلك يعتمدها شخص آخر.",
  ],
  SetOffSupportSessionNote: [
    "A set-off cannot be approved from a support session.",
    "لا يمكن اعتماد المقاصة من جلسة دعم.",
  ],
  SetOffCancelAction: ["Cancel request", "إلغاء الطلب"],
  SetOffCancelTitle: ["Cancel the set-off request", "إلغاء طلب المقاصة"],
  SetOffCancelDesc: [
    "The request is withdrawn and nothing is posted. The payment to the finance company stays due.",
    "يُسحب الطلب ولا يُرحَّل شيء. تبقى الدفعة لشركة التمويل مستحقة.",
  ],
  SetOffCancelConfirm: ["Cancel the request", "إلغاء الطلب"],
  SetOffKeepRequest: ["Keep the request", "إبقاء الطلب"],
  SetOffCancelledSuccess: ["Set-off request cancelled", "تم إلغاء طلب المقاصة"],
  // --- on the books (D11) ------------------------------------------------------------------------------------
  SetOffOnBooksTitle: [
    "The payment to the finance company was settled by set-off",
    "سُوّيت الدفعة لشركة التمويل بالمقاصة",
  ],
  SetOffOnBooksAmount: ["Settled by set-off, no cash paid", "مسوّاة بالمقاصة، دون دفع نقدي"],
  SetOffOnBooksDue: ["Still due from the finance company", "المتبقي المستحق من شركة التمويل"],
  SetOffOnBooksReceived: ["Received from the finance company", "المستلم من شركة التمويل"],
  ForwardSetOffVoidAction: ["Void the set-off", "إلغاء المقاصة"],
  ForwardSetOffVoidTitle: ["Void the set-off with the finance company", "إلغاء المقاصة مع شركة التمويل"],
  ForwardSetOffVoidDesc: [
    "Use this when the set-off was recorded by mistake, before the finance company's payment is confirmed. It is reversed on the books: the finance company again owes the full purchase amount, and the payment to it becomes due again.",
    "استخدمه إذا سُجّلت المقاصة بالخطأ وقبل تأكيد دفعة شركة التمويل. تُعكس في الدفاتر: تعود شركة التمويل مدينة بمبلغ الشراء كاملاً، وتعود الدفعة المستحقة لها مستحقة من جديد.",
  ],
  OverviewFinancierSetOffNote: ["also settled by set-off, not received in cash", "سُوّي أيضاً بالمقاصة دون استلام نقدي"],
  // --- receipt after a set-off (D6) --------------------------------------------------------------------------
  DisbursementDueAfterSetOff: ["Due from the finance company", "المستحق من شركة التمويل"],
  DisbursementSetOffGross: ["Purchase amount the finance company owes", "مبلغ الشراء المستحق على شركة التمويل"],
  DisbursementSetOffLess: [
    "Less: payment to the finance company, settled by set-off",
    "يُخصم: الدفعة لشركة التمويل المسوّاة بالمقاصة",
  ],
});

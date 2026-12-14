// Independent one-owner model. Keep the account in nominal euros, convert
// back only for reporting. No engine imports, solver or shared tax utilities.
export function reference(x) {
  let cash = x.cash, account = x.account, basis = x.basis, prices = 1;
  let tax = 0, missing = 0;
  const rows = [];
  function withdraw(net) {
    const free = Math.min(net, basis, account);
    basis -= free;
    account -= free;
    const taxable = Math.min(account, (net - free) / .78);
    account -= taxable;
    tax += taxable * .22 / prices;
    missing += (net - free - taxable * .78) / prices;
    return free + taxable * .78;
  }
  function refill() {
    cash += withdraw(Math.max(0, x.reserve * prices - cash));
  }
  function spend(amount, floor) {
    const used = Math.min(amount, Math.max(0, cash - floor * prices));
    cash -= used;
    withdraw(amount - used);
  }
  for (let m = 0; m < x.work + x.months; m++) {
    const retired = m >= x.work;
    if (retired) {
      refill();
      spend(x.expense * prices, x.reserve);
    }
    const inflation = Math.pow(1 + x.inflation, 1 / 12);
    prices *= inflation;
    cash *= inflation * Math.pow(1 + x.cashRate, 1 / 12);
    account *= inflation * Math.pow(1 + x.rate, 1 / 12);
    if (retired) refill();
    else if (x.saving < 0) spend(-x.saving * prices, 0);
    else {
      account += x.saving * prices;
      basis += x.saving * prices;
    }
    rows.push({ cash: cash / prices, account: account / prices, basis, tax, missing });
    if (missing > .000001) break;
  }
  return rows;
}

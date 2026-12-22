const R = require('../../engine/rules-data');

// 只预览已通过 validate 的位置。按 payCost 顺序计算，不展示抵押股种。
function payment(player, cost, blind) {
  const { cash } = player;
  if (blind) {
    const rule = cash ? `最低舱付清余款${cash}` : '任意船免费上船';
    return { fee: `盲乘客 · ${rule} · 余额0` };
  }
  const count = Math.max(0, Math.ceil((cost - cash) / R.LOAN.borrow));
  const balance = cash + count * R.LOAN.borrow - cost;
  const loan = count ? `自动抵押${count}张 · ` : '';
  return { loans: count, balance, fee: `${loan}支付 ${cost} ₱ · 余额${balance}` };
}

function signed(n) {
  return n > 0 ? `+${n}` : String(n);
}

function insurancePreview(player, vs) {
  const income = R.INSURANCE.advance;
  const net = [income];
  let own = '';
  // 按足额赔付估算，已付的船坞占位费不重复扣除。
  for (const key of ['A', 'B', 'C']) {
    const mine = vs.dockSlots[key] === player.seat;
    if (mine) own += key;
    net.push(net[net.length - 1] - (mine ? 0 : R.BERTHS[key].reward));
  }
  return {
    fee: `预收 ${income} ₱ · ${own ? `自占坞${own}抵赔 · ` : ''}余额${player.cash + income}`,
    hint: `进坞0/1/2/3艘·足赔净${net.map(signed).join('/')}`
  };
}

function hintText(vs, spot, paid) {
  switch (spot.kind) {
    case 'cargo': {
      const ship = vs.ships.find(s => s && s.goods === spot.goods);
      const n = ship.crew.length + 1;
      const each = Math.floor(R.GOODS[spot.goods].profit / n);
      return `按${n}人分，安全到港净${signed(each - paid)}，否则${signed(-paid)}`;
    }
    case 'dock':
    case 'harbor': {
      const berth = R.BERTHS[spot.key];
      const where = spot.kind === 'dock' ? '进坞' : '到港';
      return `${where}≥${berth.need}艘净${signed(berth.reward - paid)}，否则${signed(-paid)}`;
    }
    case 'pilot':
      return spot.key === 'small' ? '末掷前：海上1艘±1格' : '末掷前：1艘±1或±2格，或2艘各±1格';
    case 'pirate':
      return vs.movesDone < 2 ? '二掷停13可登船，留守末掷停13分赃' : '仅末掷停13可分赃';
  }
}

module.exports = function placementPreview(player, vs, spot, cost) {
  if (spot.kind === 'insurance') return insurancePreview(player, vs);
  // 有余款时，全场最低舱限制由 validate 保证。
  const blind = spot.kind === 'cargo' && player.cash < cost && !player.shares.some(s => !s.mortgaged);
  const paid = blind ? player.cash : cost;
  const estimate = payment(player, cost, blind);
  estimate.hint = hintText(vs, spot, paid);
  if (spot.kind === 'cargo' && !blind) estimate.cost = cost;
  return estimate;
};

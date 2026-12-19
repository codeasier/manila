const R = require('../../engine/rules-data');

// 只预览已通过 validate 的位置。按 payCost 顺序计算，不展示抵押股种。
function feeText(player, spot, cost, blind) {
  const { cash } = player;
  if (spot.kind === 'insurance') {
    const income = R.INSURANCE.advance;
    return `预收 ${income} 比索 · 余额${cash + income}`;
  }
  if (blind) return '盲乘客 · 免费上船 · 余额0';
  const count = Math.max(0, Math.ceil((cost - cash) / R.LOAN.borrow));
  const available = cash + count * R.LOAN.borrow;
  const loan = count ? `自动抵押${count}张 · ` : '';
  return `${loan}支付 ${cost} 比索 · 余额${available - cost}`;
}

function hintText(vs, spot, blind) {
  switch (spot.kind) {
    case 'cargo': {
      const ship = vs.ships.find(s => s && s.goods === spot.goods);
      const n = ship.crew.length + 1;
      const each = Math.floor(R.GOODS[spot.goods].profit / n);
      return `${blind ? '盲乘同分 · ' : ''}按${n}人算，安全到港每人分${each}，被劫无收益`;
    }
    case 'dock':
    case 'harbor': {
      const berth = R.BERTHS[spot.key];
      const where = spot.kind === 'dock' ? '进船坞' : '到港';
      return `${berth.label}${where}得${berth.reward}，否则无收益`;
    }
    case 'pilot':
      return spot.key === 'small' ? '末掷前：海上1艘±1格' : '末掷前：海上1艘±1或±2格，或2艘各±1格';
    case 'pirate':
      return vs.movesDone < 2 ? '二掷停13可登船，留守可分末掷停13的货款' : '登船已结束，仅末掷停13可分赃';
    case 'insurance': {
      const { A, B, C } = R.BERTHS;
      return `承担赔付：进坞1/2/3艘共赔${A.reward}/${A.reward + B.reward}/${A.reward + B.reward + C.reward}`;
    }
  }
}

module.exports = function placementPreview(player, vs, spot, cost) {
  const blind = spot.kind === 'cargo' && player.cash === 0 && !player.shares.some(s => !s.mortgaged);
  return { fee: feeText(player, spot, cost, blind), hint: hintText(vs, spot, blind) };
};

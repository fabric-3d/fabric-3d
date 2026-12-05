// Server balances only. Purchased credits have no reported original allocation,
// so the circle measures included allowance; credits remain in its tooltip.
(root=>{
  const finite=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
  function describe(state){
    const usage=state?.me?.usage;
    const plan=state?.catalog?.plans?.find(item=>item.id===usage?.plan);
    if(!usage||!finite(usage.included_hours))return {fraction:null,label:'Fabric usage unavailable. Open Account to refresh.'};
    const number=value=>new Intl.NumberFormat(undefined,{maximumFractionDigits:1}).format(value);
    let remaining=usage.included_hours,total=plan?.included_hours;
    const lines=[number(remaining)+' included Fabric hours remaining'];
    if(usage.plan==='free'&&finite(usage.free_weekly_hours_remaining)){
      remaining=Math.min(remaining,usage.free_weekly_hours_remaining);
      total=finite(total)?Math.min(total,state.catalog?.free_weekly_hours??total):null;
      lines.push(number(usage.free_weekly_hours_remaining)+' hours left this week');
    }
    if(finite(usage.purchased_credits))lines.push(number(usage.purchased_credits)+' purchased credits');
    lines.push('Cost-weighted usage · Open Account');
    return {fraction:finite(total)&&total>0?Math.min(1,remaining/total):null,label:lines.join('\n')};
  }
  const api={describe};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.FabricAllowance=api;
})(typeof window==='undefined'?globalThis:window);

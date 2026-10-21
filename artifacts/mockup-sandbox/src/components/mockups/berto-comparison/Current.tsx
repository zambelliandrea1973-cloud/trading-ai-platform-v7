import './_group.css';
// Extracted verbatim table markup from the production BERTO comparison; only dependencies/data are stubbed.
const sims = [2,3,4,5,6,7,8].map(number=>({number,strategyId:String(number),label:'Metodo guida',symbol:'—',brokerSymbol:null,enabled:false,phase:'Non avviato',reason:null,closedTrades:0,netProfit:null,netReturnPct:null,maxDrawdownPct:null,winRate:null,profitFactor:null,averageR:null,totalCosts:null,currency:null}));
const s={currency:null}; const p=sims[0]; const setSel=(_id:string)=>{};
const labels: Record<string,string>={'bsp.method':'Metodo','bsp.state':'Stato','bsp.risk':'Rischio','bsp.trades':'Trade totali','bsp.profit':'Risultato','bsp.ret':'Rendimento %','bsp.dd':'Perdita massima %','bsp.win':'Vincite %','bsp.pf':'Profit factor','bsp.avgR':'R medio','bsp.costs':'Costi','bsp.currency':'Valuta','bsp.na':'—'};
const tx=(key:string)=>labels[key]??key;
const name=(_n:number)=>''; const phase=(v:string)=>v; const riskTxt=(_x:unknown)=>'—';
const f={money:(v:number|null)=>v===null?'—':v.toLocaleString('it-IT',{minimumFractionDigits:2}),num:(v:number|null,suf='')=>v===null?'—':v.toLocaleString('it-IT')+suf};
function Badge({children}:{children:React.ReactNode;tone?:string}){return <span className="rounded border border-border px-2 py-1 text-xs">{children}</span>}
export function Current(){return <div className="min-h-screen bg-background p-6 text-foreground"><p className="mb-4 text-xs">Vista attuale estratta · Dati segnaposto, non collegati al conto</p><div className="overflow-x-auto">              <table className="w-full min-w-[52rem] text-left text-[11px]" data-testid="table-sim-compare">
                <thead className="bg-secondary/45 text-muted-foreground"><tr>
                  {["bsp.method", "bsp.state", "bsp.risk", "bsp.trades", "bsp.profit", "bsp.ret", "bsp.dd", "bsp.win", "bsp.pf", "bsp.avgR", "bsp.costs", "bsp.currency"].map((k) => <th key={k} className="px-2 py-2 font-semibold">{tx(k)}</th>)}
                </tr></thead>
                <tbody>
                  {sims.map((x) => (
                    <tr key={x.strategyId} onClick={() => setSel(x.strategyId)} className={`cursor-pointer border-t border-border hover:bg-secondary/30 ${x === p ? "bg-primary/5" : ""}`} data-testid={`row-sim-compare-${x.number}`}>
                      <td className="px-2 py-2"><span className="mono font-bold text-foreground">BERTO {x.number}</span> <span className="text-muted-foreground">{name(x.number) || x.label}</span><span className="mono block text-[10px] text-muted-foreground">{x.brokerSymbol ?? x.symbol}</span></td>
                      <td className="px-2 py-2"><Badge tone={x.enabled && x.phase === "MONITORING" ? "positive" : x.reason ? "amber" : "neutral"}>{phase(x.phase)}</Badge></td>
                      <td className="mono px-2 py-2">{riskTxt(x)}</td>
                      <td className="mono px-2 py-2">{x.closedTrades}</td>
                      <td className={`mono px-2 py-2 ${(x.netProfit ?? 0) < 0 ? "text-destructive" : ""}`}>{f.money(x.netProfit)}</td>
                      <td className="mono px-2 py-2">{f.num(x.netReturnPct, "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.maxDrawdownPct, "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.winRate, "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.profitFactor)}</td>
                      <td className="mono px-2 py-2">{f.num(x.averageR)}</td>
                      <td className="mono px-2 py-2">{f.money(x.totalCosts)}</td>
                      <td className="mono px-2 py-2">{x.currency ?? s.currency ?? tx("bsp.na")}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div></div>}
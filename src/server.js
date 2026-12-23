// SAHRAB - server.js NA KARSHE - YA DACE DA SUPABASE 100%
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const app = express();
app.use(cors());
app.use(express.json());
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const JWT_SECRET = process.env.JWT_SECRET || 'sahrab-secret-key';

function requireAuth(req,res,next){
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if(!token) return res.status(401).json({ success:false, message:'Authentication token is required.' });
  try{ req.user = jwt.verify(token, JWT_SECRET); next(); }catch(e){ return res.status(401).json({ success:false, message:'Invalid token' }); }
}
function requireCeo(req,res,next){
  const role = String(req.user?.role||'').toUpperCase();
  if(!['CEO','ADMIN','SUPER_ADMIN'].includes(role)) return res.status(403).json({ success:false, message:'CEO access only' });
  next();
}
function requireStaff(req,res,next){
  const role = String(req.user?.role||'').toUpperCase();
  if(role==='CUSTOMER') return res.status(403).json({ success:false, message:'Staff only' });
  next();
}

app.get('/', (req,res)=>res.json({ success:true, message:'Sahrab Backend Live' }));
app.get('/api/v1/health', (req,res)=>res.json({ success:true, message:'OK' }));

// DATA PLANS
app.get('/api/v1/data/plans', async (req,res)=>{
  try{ const {rows} = await pool.query(`SELECT * FROM public.data_plans WHERE is_active=true ORDER BY network ASC, price ASC`); return res.json({ success:true, data:rows }); }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});
app.get('/api/v1/data-plans', async (req,res)=>{
  try{ const {rows} = await pool.query(`SELECT * FROM public.data_plans WHERE is_active=true ORDER BY network ASC, price ASC`); return res.json({ success:true, data:rows }); }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});

// AIRTIME TO CASH
app.get('/api/v1/airtime-to-cash/config', requireAuth, async (req,res)=>{
  try{ const {rows} = await pool.query(`SELECT network, rate, service_charge, transfer_number, transfer_instruction, is_active FROM public.airtime_to_cash_rates WHERE is_active=true ORDER BY network ASC`); return res.json({ success:true, data:rows, rates:rows }); }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});
app.get('/api/v1/airtime-to-cash/rates', requireAuth, async (req,res)=>{
  try{ const {rows} = await pool.query(`SELECT network, rate, service_charge, transfer_number, transfer_instruction, is_active FROM public.airtime_to_cash_rates WHERE is_active=true ORDER BY network ASC`); return res.json({ success:true, data:rows, rates:rows }); }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});
app.get('/api/v1/airtime-to-cash/calculate', requireAuth, async (req,res)=>{
  try{
    const network = String(req.query.network||'').trim().toUpperCase(); const amount = Number(req.query.amount);
    if(!network || !Number.isFinite(amount) || amount<=0) return res.status(400).json({ success:false, message:'Valid network and amount are required' });
    const {rows} = await pool.query(`SELECT network, rate, service_charge FROM public.airtime_to_cash_rates WHERE UPPER(network)=$1 AND is_active=true LIMIT 1`, [network]);
    if(!rows.length) return res.status(404).json({ success:false, message:`No active rate for ${network}` });
    const rate = Number(rows[0].rate); const sc = Number(rows[0].service_charge||0);
    const est = Math.max(0, Number(((amount*rate)-sc).toFixed(2)));
    return res.json({ success:true, data:{ network:rows[0].network, amount, rate, service_charge:sc, estimated_receive:est } });
  }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});
app.get('/api/v1/airtime-to-cash/my', requireAuth, async (req,res)=>{
  try{ const {rows} = await pool.query(`SELECT * FROM public.airtime_to_cash WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`, [req.user.id]); return res.json({ success:true, data:rows }); }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});
app.post('/api/v1/airtime-to-cash', requireAuth, async (req,res)=>{
  try{
    const { network, sender_phone, senderPhone, amount, idempotencyKey, idempotency_key } = req.body;
    const finalPhone = sender_phone||senderPhone; const finalKey = idempotencyKey||idempotency_key||`${req.user.id}-${Date.now()}`;
    const finalNetwork = String(network||'').toUpperCase(); const finalAmount = Number(amount);
    if(!finalNetwork||!finalPhone||!finalAmount||finalAmount<=0) return res.status(400).json({ success:false, message:'Network, phone and amount are required' });
    const ex = await pool.query(`SELECT * FROM public.airtime_to_cash WHERE idempotency_key=$1 LIMIT 1`, [finalKey]);
    if(ex.rows.length>0) return res.json({ success:true, data:ex.rows[0], message:'Already submitted' });
    const rr = await pool.query(`SELECT rate, service_charge FROM public.airtime_to_cash_rates WHERE UPPER(network)=$1 AND is_active=true LIMIT 1`, [finalNetwork]);
    const rate = rr.rows.length?Number(rr.rows[0].rate):0.85; const sc = rr.rows.length?Number(rr.rows[0].service_charge||0):0;
    const est = Math.max(0, Number(((finalAmount*rate)-sc).toFixed(2)));
    const ref = 'A2C-'+Date.now()+'-'+Math.floor(Math.random()*1000);
    const {rows} = await pool.query(`INSERT INTO public.airtime_to_cash (user_id, network, sender_phone, amount, rate, estimated_receive, service_charge, status, reference, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING',$8,$9) RETURNING *`, [req.user.id, finalNetwork, finalPhone, finalAmount, rate, est, sc, ref, finalKey]);
    return res.json({ success:true, data:rows[0], message:'Initiated. Transfer airtime and wait for verification.' });
  }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});

// ================= WITHDRAW - DAIDAI DA SUPABASE =================
app.post('/api/v1/withdrawals', requireAuth, async (req,res)=>{
  const client = await pool.connect();
  try{
    const { amount, bank_name, bankName, account_number, accountNumber, account_name, accountName, idempotencyKey, idempotency_key } = req.body;
    const finalBank = bank_name||bankName; const finalAccNo = account_number||accountNumber; const finalAccName = account_name||accountName;
    const finalAmountNaira = Number(amount); const finalAmountKobo = Math.round(finalAmountNaira*100);
    const finalKey = idempotencyKey||idempotency_key||`${req.user.id}-${Date.now()}`;
    if(!finalAmountNaira||finalAmountNaira<=0) return res.status(400).json({ success:false, message:'Valid amount is required' });
    if(!finalBank||!finalAccNo||!finalAccName) return res.status(400).json({ success:false, message:'Bank, account number and account name are required' });
    if(finalAmountNaira<500) return res.status(400).json({ success:false, message:'Minimum withdrawal is ₦500' });
    await client.query('BEGIN');
    const dup = await client.query(`SELECT * FROM public.withdrawal_requests WHERE idempotency_key=$1 LIMIT 1`, [finalKey]);
    if(dup.rows.length>0){ await client.query('ROLLBACK'); return res.json({ success:true, data:dup.rows[0], message:'Already submitted' }); }
    // WALLETS TABLE - BALANCE_KOBO
    const w = await client.query(`SELECT * FROM public.wallets WHERE user_id=$1 FOR UPDATE`, [req.user.id]);
    if(!w.rows.length){ await client.query('ROLLBACK'); return res.status(404).json({ success:false, message:'Wallet not found' }); }
    const balKobo = Number(w.rows[0].balance_kobo||0);
    if(balKobo < finalAmountKobo){ await client.query('ROLLBACK'); return res.status(400).json({ success:false, message:`Insufficient balance. Balance: ₦${(balKobo/100).toFixed(2)}` }); }
    await client.query(`UPDATE public.wallets SET balance_kobo = balance_kobo - $1, updated_at=NOW() WHERE user_id=$2`, [finalAmountKobo, req.user.id]);
    const reference = 'WD-'+Date.now()+'-'+Math.floor(Math.random()*1000);
    const {rows} = await client.query(`INSERT INTO public.withdrawal_requests (user_id, amount, bank_name, account_number, account_name, status, reference, idempotency_key) VALUES ($1,$2,$3,$4,$5,'PENDING',$6,$7) RETURNING *`, [req.user.id, finalAmountNaira, finalBank, finalAccNo, finalAccName, reference, finalKey]);
    await client.query(`INSERT INTO public.transactions (user_id, type, amount, status, reference, description) VALUES ($1,'WITHDRAWAL',$2,'PENDING',$3,$4)`, [req.user.id, finalAmountNaira, reference, `Withdrawal to ${finalBank} - ${finalAccNo}`]);
    await client.query('COMMIT');
    return res.json({ success:true, data:rows[0], message:'Withdrawal submitted. Waiting for approval.' });
  }catch(err){ await client.query('ROLLBACK'); return res.status(500).json({ success:false, message:err.message }); }finally{ client.release(); }
});
app.post('/api/v1/withdraw', requireAuth, async (req,res)=>{ req.url='/api/v1/withdrawals'; app._router.handle(req,res); });
app.post('/api/v1/wallet/withdraw', requireAuth, async (req,res)=>{ req.url='/api/v1/withdrawals'; app._router.handle(req,res); });

app.get('/api/v1/withdrawals/my', requireAuth, async (req,res)=>{
  try{ const {rows} = await pool.query(`SELECT * FROM public.withdrawal_requests WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`, [req.user.id]); return res.json({ success:true, data:rows }); }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});
app.get('/api/v1/withdrawals', requireAuth, requireStaff, async (req,res)=>{
  try{
    const status = String(req.query.status||'').toUpperCase();
    const q = status ? `WHERE UPPER(w.status)=$1` : ``; const p = status?[status]:[];
    const {rows} = await pool.query(`SELECT w.*, u.full_name, u.email, u.phone FROM public.withdrawal_requests w LEFT JOIN public.users u ON u.id=w.user_id ${q} ORDER BY w.created_at DESC LIMIT 200`, p);
    return res.json({ success:true, data:rows });
  }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});
app.post('/api/v1/withdrawals/:id/approve', requireAuth, requireStaff, async (req,res)=>{
  try{
    const {rows} = await pool.query(`UPDATE public.withdrawal_requests SET status='APPROVED', reviewed_by=$1, reviewed_at=NOW(), updated_at=NOW() WHERE id=$2 AND UPPER(status)='PENDING' RETURNING *`, [req.user.id, req.params.id]);
    if(!rows.length) return res.status(404).json({ success:false, message:'Not found or already reviewed' });
    await pool.query(`UPDATE public.transactions SET status='SUCCESS' WHERE reference=$1`, [rows[0].reference]);
    return res.json({ success:true, data:rows[0], message:'Approved. Send money to user now.' });
  }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});
app.post('/api/v1/withdrawals/:id/reject', requireAuth, requireStaff, async (req,res)=>{
  const client = await pool.connect();
  try{
    const { reason, review_note } = req.body||{};
    await client.query('BEGIN');
    const {rows} = await client.query(`SELECT * FROM public.withdrawal_requests WHERE id=$1 FOR UPDATE`, [req.params.id]);
    if(!rows.length){ await client.query('ROLLBACK'); return res.status(404).json({ success:false, message:'Not found' }); }
    if(String(rows[0].status).toUpperCase()!=='PENDING'){ await client.query('ROLLBACK'); return res.status(400).json({ success:false, message:`Already ${rows[0].status}` }); }
    // MAYAR DA KUDI - KOBO
    await client.query(`UPDATE public.wallets SET balance_kobo = balance_kobo + $1, updated_at=NOW() WHERE user_id=$2`, [Math.round(Number(rows[0].amount)*100), rows[0].user_id]);
    const upd = await client.query(`UPDATE public.withdrawal_requests SET status='REJECTED', review_note=$1, reviewed_by=$2, reviewed_at=NOW(), updated_at=NOW() WHERE id=$3 RETURNING *`, [reason||review_note||'Rejected by admin', req.user.id, req.params.id]);
    await client.query(`UPDATE public.transactions SET status='FAILED' WHERE reference=$1`, [rows[0].reference]);
    await client.query('COMMIT');
    return res.json({ success:true, data:upd.rows[0], message:'Rejected. Money refunded.' });
  }catch(err){ await client.query('ROLLBACK'); return res.status(500).json({ success:false, message:err.message }); }finally{ client.release(); }
});
app.post('/api/v1/withdrawals/:id/complete', requireAuth, requireStaff, async (req,res)=>{
  try{
    const {rows} = await pool.query(`UPDATE public.withdrawal_requests SET status='COMPLETED', updated_at=NOW() WHERE id=$1 AND UPPER(status) IN ('PENDING','APPROVED') RETURNING *`, [req.params.id]);
    if(!rows.length) return res.status(404).json({ success:false, message:'Not found or already completed' });
    await pool.query(`UPDATE public.transactions SET status='SUCCESS' WHERE reference=$1`, [rows[0].reference]);
    return res.json({ success:true, data:rows[0], message:'Marked as completed.' });
  }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});

// CEO DASHBOARD
app.get('/api/v1/ceo/dashboard', requireAuth, requireCeo, async (req,res)=>{
  try{
    const [u,s,a,d,wd,sales,a2c,comm,recent,pend] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS c FROM public.users WHERE UPPER(role)='CUSTOMER'`),
      pool.query(`SELECT COUNT(*)::int AS c FROM public.users WHERE UPPER(role)<>'CUSTOMER'`),
      pool.query(`SELECT COUNT(*)::int AS c FROM public.users WHERE UPPER(role)='AGENT'`),
      pool.query(`SELECT COALESCE(SUM(amount),0)::float AS s FROM public.transactions WHERE UPPER(type) IN ('DEPOSIT','FUND_WALLET') AND UPPER(status) IN ('SUCCESS','SUCCESSFUL','COMPLETED')`),
      pool.query(`SELECT COALESCE(SUM(amount),0)::float AS s FROM public.transactions WHERE UPPER(type)='WITHDRAWAL' AND UPPER(status) IN ('SUCCESS','SUCCESSFUL','COMPLETED','APPROVED')`),
      pool.query(`SELECT COALESCE(SUM(CASE WHEN UPPER(type)='DATA' THEN amount ELSE 0 END),0)::float AS data_sales, COALESCE(SUM(CASE WHEN UPPER(type)='AIRTIME' THEN amount ELSE 0 END),0)::float AS airtime_sales, COALESCE(SUM(amount),0)::float AS total_sales, COALESCE(SUM(COALESCE(cost,0)),0)::float AS total_cost FROM public.transactions WHERE UPPER(type) IN ('DATA','AIRTIME') AND UPPER(status) IN ('SUCCESS','SUCCESSFUL','COMPLETED')`),
      pool.query(`SELECT COUNT(*)::int AS c FROM public.airtime_to_cash`),
      pool.query(`SELECT COALESCE(SUM(COALESCE(commission,0)),0)::float AS s FROM public.transactions WHERE UPPER(status) IN ('SUCCESS','SUCCESSFUL','COMPLETED')`),
      pool.query(`SELECT * FROM public.transactions ORDER BY created_at DESC LIMIT 10`),
      pool.query(`SELECT COUNT(*)::int AS c, COALESCE(SUM(amount),0)::float AS s FROM public.withdrawal_requests WHERE UPPER(status)='PENDING'`),
    ]);
    const profit = Number((sales.rows[0].total_sales - sales.rows[0].total_cost - comm.rows[0].s).toFixed(2));
    return res.json({ success:true, data:{ totalUsers:u.rows[0].c, totalStaff:s.rows[0].c, activeAgents:a.rows[0].c, totalDeposits:d.rows[0].s, totalWithdrawals:wd.rows[0].s, totalDataSales:sales.rows[0].data_sales, totalAirtimeSales:sales.rows[0].airtime_sales, totalAirtimeToCash:a2c.rows[0].c, totalProfit:profit, pendingWithdrawals:pend.rows[0].c, pendingWithdrawalAmount:pend.rows[0].s, recentTransactions:recent.rows } });
  }catch(err){ return res.status(500).json({ success:false, message:err.message }); }
});

app.use((req,res)=>res.status(404).json({ success:false, message:'API route not found' }));
const PORT = process.env.PORT||5000;
app.listen(PORT, ()=>console.log(`Sahrab Backend running on ${PORT}`));

import { useState, useEffect, useMemo } from 'react';
import { Plus, Trash2, Filter, AlertTriangle, TrendingUp, TrendingDown, DollarSign, Calendar, Send, Eye, EyeOff, Gift } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { paymentsAPI, groupsAPI, studentsAPI, coursesAPI, smsAPI } from '../../utils/api';
import { formatMoney } from '../../utils/helpers';
import MonthlyReport from './MonthlyReport';

// Moliya summalarini yashirish (Boshqaruv sahifasi bilan umumiy holat)
const HIDE_KEY = 'dashboard_hide_stats';
const HIDDEN = '••••••';

function readHidden() {
  try {
    const v = localStorage.getItem(HIDE_KEY);
    return v === null ? true : v === '1';
  } catch (_) {
    return true;
  }
}

// TOP-5 chegirmalar (oy uchun) — jadval bo'lmasa ham xato bermaydi
async function fetchDiscounts(validMonth) {
  try {
    const r = await api.get('/rewards/discounts', { params: { validMonth } });
    return Array.isArray(r.data) ? r.data : [];
  } catch (_) {
    return [];
  }
}

// Chegirmali narx: 1 000 so'mgacha yaxlitlanadi
const applyPercent = (price, percent) =>
  Math.round((Number(price) * (100 - Number(percent))) / 100 / 1000) * 1000;

// Kursga qarab dinamik narx: 5-sanagacha = discountPrice, keyin = price
const getDynamicPrice = (course) => {
  if (!course) return 0;
  const day = new Date().getDate();
  const hasDiscount = course.discountPrice && course.discountPrice > 0;
  return day <= 5 && hasDiscount ? course.discountPrice : course.price;
};

// ==================== BO'LIB TO'LASH ====================
// Bir o'quvchining bir oy uchun to'lovlari → { paid, due, remaining, parts }
// due — bo'lib to'lashda kiritilgan to'liq summa (oxirgisi). Eski to'lovlarda due yo'q → to'liq to'langan.
function monthState(payments, studentId, month) {
  const list = payments
    .filter(p => p.studentId === studentId && p.monthFor === month)
    .sort((a, b) => new Date(a.createdAt || a.paymentDate) - new Date(b.createdAt || b.paymentDate));
  const paid = list.reduce((s, p) => s + p.amount, 0);
  let due = null;
  list.forEach(p => { if (p.monthTotal) due = p.monthTotal; });
  const remaining = due !== null ? Math.max(0, due - paid) : 0;
  return { list, paid, due, remaining, parts: list.length };
}

export default function Finance() {
  const [payments, setPayments] = useState([]);
  const [groups, setGroups] = useState([]);
  const [students, setStudents] = useState([]);
  const [courses, setCourses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [filterGroup, setFilterGroup] = useState('');
  const [filterMonth, setFilterMonth] = useState('');
  const [stats, setStats] = useState(null);
  const [preselectedStudent, setPreselectedStudent] = useState(null);
  const [preselectedMonth, setPreselectedMonth] = useState(null);
  const [sendingSms, setSendingSms] = useState({});
  const [showPaymentsList, setShowPaymentsList] = useState(false); // Yashirilgan bo'ladi
  const [hidden, setHidden] = useState(readHidden);
  const [discounts, setDiscounts] = useState([]);

  const toggleHidden = () => {
    setHidden(prev => {
      const next = !prev;
      try { localStorage.setItem(HIDE_KEY, next ? '1' : '0'); } catch (_) { /* ignore */ }
      return next;
    });
  };
  const money = (v) => (hidden ? HIDDEN : formatMoney(v));

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    try {
      const [p, g, s, st, c] = await Promise.all([
        paymentsAPI.getAll(),
        groupsAPI.getAll(),
        studentsAPI.getAll(),
        paymentsAPI.getStats(),
        coursesAPI.getAll(),
      ]);
      setPayments(p.data);
      setGroups(g.data);
      setStudents(s.data);
      setStats(st.data);
      setCourses(c.data);
    } catch (e) {} finally { setLoading(false); }
  };

  const handleDelete = async (id) => {
    if (!confirm("Bu to'lovni o'chirishni xohlaysizmi?")) return;
    try { await paymentsAPI.delete(id); toast.success("To'lov o'chirildi!"); loadData(); } catch (e) {}
  };

  const openPaymentForStudent = (student, month = null) => {
    setPreselectedStudent(student);
    setPreselectedMonth(month);
    setShowModal(true);
  };

  const sendPaymentReminder = async (student) => {
    if (!student.parentPhone) { toast.error("Telefon raqami yo'q!"); return; }
    if (!confirm(`${student.fullName} ota-onasiga eslatma SMS yuborilsinmi?`)) return;

    setSendingSms(prev => ({ ...prev, [student.id]: true }));
    try {
      const message = `RoboSchool: Hurmatli ota-ona! ${student.fullName} ning to'lov muddati yaqinlashdi. Iltimos, to'lovni amalga oshiring.`;
      await smsAPI.send({ phone: student.parentPhone, message });
      toast.success(`${student.fullName} ga eslatma SMS yuborildi!`);
    } catch (e) {
      toast.error('SMS yuborishda xatolik!');
    } finally {
      setSendingSms(prev => ({ ...prev, [student.id]: false }));
    }
  };

  const sendThankYouSms = async (student) => {
    if (!student.parentPhone) { toast.error("Telefon raqami yo'q!"); return; }
    if (!confirm(`${student.fullName} ota-onasiga tashakkur SMS yuborilsinmi?`)) return;

    setSendingSms(prev => ({ ...prev, [student.id]: true }));
    try {
      const message = `Hurmatli ${student.fullName}! To'lovni o'z vaqtida qilganingiz uchun tashakkur. Hurmat bilan ROBOSCHOOL`;
      await smsAPI.send({ phone: student.parentPhone, message });
      toast.success(`${student.fullName} ga tashakkur SMS yuborildi!`);
    } catch (e) {
      toast.error('SMS yuborishda xatolik!');
    } finally {
      setSendingSms(prev => ({ ...prev, [student.id]: false }));
    }
  };

  const sendBulkReminder = async (debtors) => {
    if (debtors.length === 0) return;
    if (!confirm(`${debtors.length} ta qarzdor ota-onasiga eslatma SMS yuborilsinmi?`)) return;

    let sent = 0, failed = 0;
    for (const student of debtors) {
      if (!student.parentPhone) { failed++; continue; }
      try {
        const message = `RoboSchool: Hurmatli ota-ona! ${student.fullName} ning to'lov muddati yaqinlashdi. Iltimos, to'lovni amalga oshiring.`;
        await smsAPI.send({ phone: student.parentPhone, message });
        sent++;
      } catch (e) { failed++; }
    }
    toast.success(`${sent} ta SMS yuborildi! ${failed > 0 ? `${failed} ta xatolik` : ''}`);
  };

  const sendBulkThankYou = async (paid) => {
    if (paid.length === 0) return;
    if (!confirm(`${paid.length} ta to'lagan ota-onaga tashakkur SMS yuborilsinmi?`)) return;

    let sent = 0, failed = 0;
    for (const student of paid) {
      if (!student.parentPhone) { failed++; continue; }
      try {
        const message = `Hurmatli ${student.fullName}! To'lovni o'z vaqtida qilganingiz uchun tashakkur. Hurmat bilan ROBOSCHOOL`;
        await smsAPI.send({ phone: student.parentPhone, message });
        sent++;
      } catch (e) { failed++; }
    }
    toast.success(`${sent} ta tashakkur SMS yuborildi! ${failed > 0 ? `${failed} ta xatolik` : ''}`);
  };

  const filtered = payments.filter(p => {
    const matchGroup = !filterGroup || p.student?.groupId === filterGroup;
    const matchMonth = !filterMonth || p.monthFor === filterMonth;
    return matchGroup && matchMonth;
  });

  const filteredTotal = filtered.reduce((s, p) => s + p.amount, 0);
  const months = [...new Set(payments.map(p => p.monthFor).filter(Boolean))].sort().reverse();
  const today = new Date().getDate();
  const selectedMonth = filterMonth || new Date().toISOString().slice(0, 7);

  // Tanlangan oy uchun TOP chegirmalar
  useEffect(() => {
    let alive = true;
    fetchDiscounts(selectedMonth).then(list => { if (alive) setDiscounts(list); });
    return () => { alive = false; };
  }, [selectedMonth]);

  const discountByStudent = useMemo(() => {
    const m = new Map();
    discounts.forEach(d => m.set(d.studentId, d));
    return m;
  }, [discounts]);

  const groupBreakdown = useMemo(() => {
    return groups.map(g => {
      const groupStudents = students.filter(s => s.groupId === g.id && s.status === 'ACTIVE');
      const paid = [];
      const partial = [];
      const debtors = [];
      const coursePrice = getDynamicPrice(g.course);
      groupStudents.forEach(s => {
        const st = monthState(payments, s.id, selectedMonth);
        if (st.parts === 0) {
          debtors.push(s);
        } else if (st.remaining > 0) {
          partial.push({ ...s, paidAmount: st.paid, monthTotal: st.due, remaining: st.remaining, parts: st.parts });
        } else {
          paid.push({ ...s, paymentAmount: st.paid, paymentDate: st.list[st.list.length - 1].paymentDate, parts: st.parts });
        }
      });
      return { group: g, paid, partial, debtors, total: groupStudents.length, coursePrice };
    }).filter(g => g.total > 0);
  }, [groups, students, payments, selectedMonth]);

  if (loading) return <div className="flex justify-center py-20"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-teal-600" /></div>;

  return (
    <div className="space-y-6 animate-fadeIn">
      <MonthlyReport hidden={hidden} />

      {/* Statistika (ko'z tugmasi bilan yashiriladi) */}
      <div className="flex justify-end -mb-3">
        <button
          onClick={toggleHidden}
          className="flex items-center gap-2 px-3 py-1.5 rounded-xl text-sm font-semibold border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 transition-all"
          title={hidden ? "Ko'rsatish" : 'Yashirish'}
        >
          {hidden ? <EyeOff size={16} /> : <Eye size={16} />}
          {hidden ? "Summalarni ko'rsatish" : 'Summalarni yashirish'}
        </button>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-gray-200 p-5">
          <div className="text-2xl mb-2">💰</div>
          <p className="text-xs text-gray-500">Umumiy daromad</p>
          <p className={`text-2xl font-extrabold ${hidden ? 'text-gray-300 tracking-widest' : 'text-green-600'}`}>{money(stats?.totalRevenue || 0)}</p>
        </div>
        <div className="bg-white rounded-2xl border border-gray-200 p-5">
          <div className="text-2xl mb-2">📅</div>
          <p className="text-xs text-gray-500">Oylik daromad</p>
          <p className={`text-2xl font-extrabold ${hidden ? 'text-gray-300 tracking-widest' : 'text-blue-600'}`}>{money(stats?.monthlyRevenue || 0)}</p>
        </div>
        <div className="bg-white rounded-2xl border border-gray-200 p-5">
          <div className="text-2xl mb-2">📊</div>
          <p className="text-xs text-gray-500">Kurslar soni</p>
          <p className="text-2xl font-extrabold text-teal-600">{courses.length}</p>
          <p className="text-xs mt-1 text-gray-400">
            {today <= 5 ? `⏰ Chegirma: ${5 - today} kun qoldi` : `📌 5-sanadan o'tgan`}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-gray-200 p-5">
          <div className="text-2xl mb-2">⚠️</div>
          <p className="text-xs text-gray-500">Umumiy qarz</p>
          <p className={`text-2xl font-extrabold ${hidden ? 'text-gray-300 tracking-widest' : 'text-red-600'}`}>{money(stats?.totalDebt || 0)}</p>
        </div>
      </div>

      {/* TOP-5 chegirmalar (tanlangan oy uchun) */}
      {discounts.length > 0 && (
        <div className="p-4 rounded-2xl border bg-rose-50 border-rose-200">
          <div className="flex items-center justify-between gap-3 mb-3">
            <p className="text-sm font-bold text-rose-700 flex items-center gap-2">
              <Gift size={18} /> {discounts[0].discountPercent}% chegirma — {discounts[0].validMonthLabel}
              <span className="font-normal text-rose-500">({discounts[0].periodLabel} TOP-{discounts.length})</span>
            </p>
            <span className="text-xs font-bold text-rose-600 bg-white rounded-full px-3 py-1">
              {discounts.filter(d => d.applied).length}/{discounts.length} qo'llanildi
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
            {discounts.map(d => {
              const st = students.find(s => s.id === d.studentId);
              return (
                <div key={d.id} className={`rounded-xl p-3 border ${d.applied ? 'bg-green-50 border-green-200' : 'bg-white border-rose-100'}`}>
                  <p className="text-sm font-bold text-gray-800 truncate">{d.rank}. {d.studentName}</p>
                  <p className="text-[10px] text-gray-400 truncate">{d.groupName || '—'} • {d.points} ball</p>
                  {d.applied ? (
                    <p className="text-xs font-bold text-green-600 mt-1.5">✅ Qo'llanildi</p>
                  ) : st ? (
                    <button onClick={() => openPaymentForStudent(st)}
                      className="mt-1.5 w-full text-xs font-bold px-2 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700">
                      💰 Chegirma bilan to'lov
                    </button>
                  ) : (
                    <p className="text-[10px] text-gray-400 mt-1.5">O'quvchi faol emas</p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Kurs narxlari */}
      <div className={`p-4 rounded-2xl border ${today <= 5 ? 'bg-green-50 border-green-200' : 'bg-orange-50 border-orange-200'}`}>
        <div className="flex items-center gap-3 mb-3">
          <Calendar size={20} className={today <= 5 ? 'text-green-600' : 'text-orange-600'} />
          <p className="text-sm font-bold">
            {today <= 5 ? "🟢 Chegirmali muddat (5-sanagacha)" : "🟠 Chegirma muddati o'tgan"}
          </p>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          {courses.map(c => {
            const currentPrice = getDynamicPrice(c);
            const isDiscounted = today <= 5 && c.discountPrice && c.discountPrice > 0;
            return (
              <div key={c.id} className="bg-white/80 rounded-xl p-3 text-center border border-white/50">
                <span className="text-lg">{c.icon}</span>
                <p className="text-xs font-bold mt-1" style={{ color: c.color }}>{c.name}</p>
                <p className="text-sm font-extrabold mt-1">{formatMoney(currentPrice)}</p>
                {isDiscounted && (
                  <p className="text-[10px] text-gray-400 line-through">{formatMoney(c.price)}</p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Filtr va Qo'shish */}
      <div className="flex flex-col sm:flex-row justify-between gap-3">
        <div className="flex gap-3 flex-wrap">
          <div className="relative">
            <Filter size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <select value={filterGroup} onChange={e => setFilterGroup(e.target.value)}
              className="pl-9 pr-4 py-2.5 border-2 border-gray-200 rounded-xl text-sm focus:border-teal-500 focus:outline-none bg-white min-w-[180px]">
              <option value="">Barcha guruhlar</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.course?.icon} {g.name}</option>)}
            </select>
          </div>
          <select value={filterMonth} onChange={e => setFilterMonth(e.target.value)}
            className="px-4 py-2.5 border-2 border-gray-200 rounded-xl text-sm focus:border-teal-500 focus:outline-none bg-white">
            <option value="">Barcha oylar</option>
            {months.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          {(filterGroup || filterMonth) && (
            <div className="flex items-center text-sm font-semibold text-teal-600 bg-teal-50 px-3 rounded-xl">
              Jami: {money(filteredTotal)}{!hidden && " so'm"} ({filtered.length} ta)
            </div>
          )}
        </div>
        <button onClick={() => { setPreselectedStudent(null); setShowModal(true); }}
          className="flex items-center gap-2 px-5 py-2.5 bg-teal-600 text-white rounded-xl text-sm font-semibold hover:bg-teal-700">
          <Plus size={18} /> To'lov qabul qilish
        </button>
      </div>

      {/* To'lovlar jadvali (YASHIRILGAN — tugma orqali ochiladi) */}
      <div className="bg-white rounded-2xl border border-gray-200">
        <div className="p-4 border-b flex justify-between items-center">
          <div className="flex items-center gap-3">
            <h3 className="font-bold">So'nggi to'lovlar</h3>
            <span className="text-sm text-gray-500">{filtered.length} ta to'lov</span>
          </div>
          <button onClick={() => setShowPaymentsList(!showPaymentsList)}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-all ${
              showPaymentsList
                ? 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                : 'bg-teal-600 text-white hover:bg-teal-700'
            }`}>
            {showPaymentsList ? (
              <><EyeOff size={16} /> Yashirish</>
            ) : (
              <><Eye size={16} /> Ko'rish</>
            )}
          </button>
        </div>
        {showPaymentsList && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="bg-gray-50">
                  {['#', "O'quvchi", 'Guruh', 'Summa', "To'lov turi", 'Sana', 'Oy uchun', 'Izoh', 'Amal'].map(h =>
                    <th key={h} className="px-3 py-3 text-left text-xs font-semibold text-gray-500 uppercase">{h}</th>)}
                </tr></thead>
                <tbody>{filtered.map((p, i) => (
                  <tr key={p.id} className="border-t border-gray-50 hover:bg-gray-50/50">
                    <td className="px-3 py-3 text-gray-400">{i + 1}</td>
                    <td className="px-3 py-3 font-semibold">{p.student?.fullName || '—'}</td>
                    <td className="px-3 py-3">
                      <span className="text-xs px-2 py-1 rounded-lg font-semibold" style={{ background: `${p.student?.group?.course?.color}15`, color: p.student?.group?.course?.color }}>
                        {p.student?.group?.course?.icon} {p.student?.group?.name || '—'}
                      </span>
                    </td>
                    <td className="px-3 py-3 font-bold text-green-600">
                      +{formatMoney(p.amount)}
                      {p.monthTotal && p.amount < p.monthTotal && (
                        <span className="block text-[10px] font-semibold text-amber-600">🟡 qism • jami {formatMoney(p.monthTotal)}</span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`text-xs px-2 py-1 rounded-lg font-semibold ${
                        p.paymentMethod === 'CASH' ? 'bg-green-50 text-green-700' :
                        p.paymentMethod === 'CLICK' ? 'bg-blue-50 text-blue-700' :
                        p.paymentMethod === 'PAYME' ? 'bg-cyan-50 text-cyan-700' : 'bg-gray-50 text-gray-700'
                      }`}>{p.paymentMethod === 'CASH' ? 'Naqd' : p.paymentMethod}</span>
                    </td>
                    <td className="px-3 py-3 text-gray-500 text-xs">{new Date(p.paymentDate).toLocaleDateString('uz-UZ')}</td>
                    <td className="px-3 py-3 text-gray-600">{p.monthFor || '—'}</td>
                    <td className="px-3 py-3 text-gray-400 text-xs">{p.note || '—'}</td>
                    <td className="px-3 py-3">
                      <button onClick={() => handleDelete(p.id)} className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-100" title="O'chirish"><Trash2 size={14} /></button>
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {filtered.length === 0 && <p className="text-center text-gray-400 py-10">To'lov topilmadi</p>}
          </>
        )}
        {!showPaymentsList && (
          <div className="p-8 text-center">
            <p className="text-gray-400 text-sm">🔒 To'lovlar ro'yxati yashirilgan</p>
            <p className="text-xs text-gray-300 mt-1">Ko'rish uchun yuqoridagi "Ko'rish" tugmasini bosing</p>
          </div>
        )}
      </div>

      {/* Guruhlar kesimida */}
      <div className="bg-white rounded-2xl border border-gray-200 p-5">
        <div className="flex justify-between items-center mb-4">
          <h3 className="font-bold flex items-center gap-2">
            <Calendar size={18} className="text-teal-600" />
            Guruhlar kesimida — {selectedMonth}
          </h3>
          <input type="month" value={selectedMonth}
            onChange={e => setFilterMonth(e.target.value)}
            className="px-3 py-2 border-2 border-gray-200 rounded-xl text-sm focus:border-teal-500 focus:outline-none" />
        </div>
        {groupBreakdown.length === 0 ? (
          <p className="text-center text-gray-400 py-10">Guruh topilmadi</p>
        ) : (
          <div className="space-y-4">
            {groupBreakdown.map(({ group, paid, partial, debtors, total, coursePrice }) => {
              const pct = total > 0 ? Math.round((paid.length / total) * 100) : 0;
              const c = group.course;
              return (
                <div key={group.id} className="border border-gray-200 rounded-2xl overflow-hidden">
                  <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center px-4 py-3 gap-2" style={{ background: `${c?.color}10` }}>
                    <div className="flex items-center gap-2">
                      <span className="text-xl">{c?.icon}</span>
                      <div>
                        <p className="font-bold text-sm" style={{ color: c?.color }}>{group.name}</p>
                        <p className="text-xs text-gray-500">
                          {total} o'quvchi • {paid.length} to'lagan{partial.length ? ` • ${partial.length} qisman` : ''} • {debtors.length} qarzdor
                          {c?.price ? ` • ${formatMoney(coursePrice)} so'm` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {paid.length > 0 && (
                        <button onClick={() => sendBulkThankYou(paid)}
                          className="flex items-center gap-1 px-3 py-1.5 bg-green-600 text-white rounded-lg text-xs font-semibold hover:bg-green-700"
                          title="Barcha to'laganlarga tashakkur SMS">
                          <Send size={12} /> {paid.length} ta tashakkur
                        </button>
                      )}
                      {debtors.length + partial.length > 0 && (
                        <button onClick={() => sendBulkReminder([...partial, ...debtors])}
                          className="flex items-center gap-1 px-3 py-1.5 bg-yellow-500 text-white rounded-lg text-xs font-semibold hover:bg-yellow-600"
                          title="Barcha qarzdorlarga eslatma SMS">
                          <Send size={12} /> {debtors.length + partial.length} ta eslatma
                        </button>
                      )}
                      <div className="text-right">
                        <p className="text-lg font-extrabold" style={{ color: c?.color }}>{pct}%</p>
                        <div className="w-24 bg-gray-200 rounded-full h-1.5 mt-1">
                          <div className="h-1.5 rounded-full" style={{ width: `${pct}%`, background: c?.color }} />
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-gray-100">
                    <div className="p-4">
                      <h4 className="text-xs font-bold text-green-600 mb-2">✅ To'laganlar ({paid.length})</h4>
                      {paid.length === 0 ? (
                        <p className="text-xs text-gray-400 py-2">Hech kim to'lamagan</p>
                      ) : (
                        <div className="space-y-1.5 max-h-48 overflow-y-auto">
                          {paid.map(s => (
                            <div key={s.id} className="flex justify-between items-center p-2 bg-green-50/50 rounded-lg">
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-gray-700 truncate">{s.fullName}</p>
                                {s.parentPhone && <p className="text-[10px] text-gray-400 font-mono">{s.parentPhone}</p>}
                              </div>
                              <div className="flex items-center gap-1.5 ml-2">
                                <span className="text-xs font-bold text-green-600">
                                  +{hidden ? HIDDEN : formatMoney(s.paymentAmount)}
                                  {s.parts > 1 && <span className="block text-[10px] font-semibold text-gray-400 text-right">{s.parts} qismda</span>}
                                </span>
                                <button onClick={() => sendThankYouSms(s)}
                                  disabled={sendingSms[s.id]}
                                  className="p-1.5 bg-green-600 text-white rounded-lg hover:bg-green-700 text-xs font-bold disabled:opacity-50"
                                  title="Tashakkur SMS">
                                  {sendingSms[s.id] ? '...' : '💚'}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="p-4">
                      {partial.length > 0 && (
                        <div className="mb-4">
                          <h4 className="text-xs font-bold text-amber-600 mb-2">🟡 Qisman to'laganlar ({partial.length})</h4>
                          <div className="space-y-1.5 max-h-48 overflow-y-auto">
                            {partial.map(s => {
                              const pctPaid = Math.min(100, Math.round((s.paidAmount / s.monthTotal) * 100));
                              return (
                                <div key={s.id} className="p-2 bg-amber-50/70 border border-amber-100 rounded-lg">
                                  <div className="flex justify-between items-center gap-2">
                                    <div className="flex-1 min-w-0">
                                      <p className="text-sm font-medium text-gray-700 truncate">{s.fullName}</p>
                                      <p className="text-[11px] text-gray-500">
                                        To'landi: <b className="text-green-600">{hidden ? HIDDEN : formatMoney(s.paidAmount)}</b>
                                        {' / '}{hidden ? HIDDEN : formatMoney(s.monthTotal)}
                                        {s.parts > 1 ? ` • ${s.parts} qism` : ''}
                                      </p>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <span className="text-xs font-bold text-red-600 mr-1 text-right">
                                        Qarz<br />-{hidden ? HIDDEN : formatMoney(s.remaining)}
                                      </span>
                                      <button onClick={() => openPaymentForStudent(s, selectedMonth)}
                                        className="p-1.5 bg-teal-600 text-white rounded-lg hover:bg-teal-700 text-xs font-bold"
                                        title="Qolganini to'lash">💰</button>
                                      <button onClick={() => sendPaymentReminder(s)}
                                        disabled={sendingSms[s.id]}
                                        className="p-1.5 bg-yellow-500 text-white rounded-lg hover:bg-yellow-600 text-xs font-bold disabled:opacity-50"
                                        title="To'lov eslatma SMS">
                                        {sendingSms[s.id] ? '...' : '📱'}
                                      </button>
                                    </div>
                                  </div>
                                  <div className="w-full bg-amber-100 rounded-full h-1.5 mt-1.5">
                                    <div className="h-1.5 rounded-full bg-amber-500" style={{ width: `${pctPaid}%` }} />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                      <h4 className="text-xs font-bold text-red-600 mb-2">❌ Qarzdorlar ({debtors.length})</h4>
                      {debtors.length === 0 ? (
                        <p className="text-xs text-green-600 py-2 font-semibold">{partial.length ? "To'lamagan yo'q" : "🎉 Hammasi to'lagan!"}</p>
                      ) : (
                        <div className="space-y-1.5 max-h-48 overflow-y-auto">
                          {debtors.map(s => (
                            <div key={s.id} className="flex justify-between items-center p-2 bg-red-50/50 rounded-lg">
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-gray-700 truncate">
                                  {s.fullName}
                                  {discountByStudent.get(s.id) && !discountByStudent.get(s.id).applied && (
                                    <span className="ml-1.5 text-[10px] font-bold text-rose-600 bg-rose-50 rounded px-1.5">🎁 {discountByStudent.get(s.id).discountPercent}%</span>
                                  )}
                                </p>
                                {s.parentPhone && <p className="text-[10px] text-gray-400 font-mono">{s.parentPhone}</p>}
                              </div>
                              <div className="flex items-center gap-1.5 ml-2">
                                <span className="text-xs font-bold text-red-600 mr-1">
                                  -{formatMoney(discountByStudent.get(s.id) && !discountByStudent.get(s.id).applied
                                    ? applyPercent(coursePrice, discountByStudent.get(s.id).discountPercent)
                                    : coursePrice)}
                                </span>
                                <button onClick={() => openPaymentForStudent(s, selectedMonth)}
                                  className="p-1.5 bg-teal-600 text-white rounded-lg hover:bg-teal-700 text-xs font-bold"
                                  title="To'lov qabul qilish">💰</button>
                                <button onClick={() => sendPaymentReminder(s)}
                                  disabled={sendingSms[s.id]}
                                  className="p-1.5 bg-yellow-500 text-white rounded-lg hover:bg-yellow-600 text-xs font-bold disabled:opacity-50"
                                  title="To'lov eslatma SMS">
                                  {sendingSms[s.id] ? '...' : '📱'}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {showModal && <PaymentModal
        groups={groups}
        students={students}
        courses={courses}
        preselectedStudent={preselectedStudent}
        preselectedMonth={preselectedMonth}
        payments={payments}
        onSave={async (form, usedDiscount) => {
          try {
            await paymentsAPI.create(form);
            toast.success(form.notify ? "To'lov qabul qilindi! Ota-onaga SMS yuborilmoqda 📱" : "To'lov qabul qilindi!");
            if (usedDiscount && !usedDiscount.applied) {
              try {
                await api.patch(`/rewards/discounts/${usedDiscount.id}`, { applied: true });
                toast.success(`🎁 ${usedDiscount.discountPercent}% chegirma qo'llanildi deb belgilandi`);
              } catch (_) {
                toast.error("Chegirmani belgilab bo'lmadi — Boshqaruv sahifasida qo'lda belgilang");
              }
            }
            fetchDiscounts(selectedMonth).then(setDiscounts);
            setShowModal(false);
            setPreselectedStudent(null);
            setPreselectedMonth(null);
            loadData();
          } catch (e) {}
        }}
        onClose={() => { setShowModal(false); setPreselectedStudent(null); setPreselectedMonth(null); }}
      />}
    </div>
  );
}

// ==================== TO'LOV MODAL ====================
function PaymentModal({ groups, students, courses, preselectedStudent, preselectedMonth, payments = [], onSave, onClose }) {
  const [filterGroup, setFilterGroup] = useState(preselectedStudent?.groupId || '');

  const initStudent = preselectedStudent;
  const initGroup = initStudent ? groups.find(g => g.id === initStudent.groupId) : null;
  const initPrice = initGroup?.course ? getDynamicPrice(initGroup.course) : '';

  const [form, setForm] = useState({
    studentId: preselectedStudent?.id || '',
    amount: initPrice || '',
    paymentMethod: 'CASH',
    monthFor: preselectedMonth || new Date().toISOString().slice(0, 7),
    note: '',
  });
  // Bo'lib to'lash: yoqilgan bo'lsa, oylik to'liq summa alohida kiritiladi
  const [split, setSplit] = useState(false);
  const [notify, setNotify] = useState(true); // ota-onaga "to'lov qabul qilindi" SMS
  const [monthTotal, setMonthTotal] = useState('');
  const [modalDiscounts, setModalDiscounts] = useState([]);
  const [useDiscount, setUseDiscount] = useState(false);

  // To'lov qaysi oy uchun bo'lsa — o'sha oyning TOP chegirmalari
  useEffect(() => {
    let alive = true;
    fetchDiscounts(form.monthFor).then(list => { if (alive) setModalDiscounts(list); });
    return () => { alive = false; };
  }, [form.monthFor]);

  const ic = "w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl text-sm focus:border-teal-500 focus:outline-none";
  const filteredStudents = filterGroup ? students.filter(s => s.groupId === filterGroup) : students;
  const today = new Date().getDate();

  const selectedStudent = students.find(s => s.id === form.studentId);
  const selectedGroup = selectedStudent ? groups.find(g => g.id === selectedStudent.groupId) : null;
  const selectedCourse = selectedGroup?.course || null;
  const coursePrice = selectedCourse ? getDynamicPrice(selectedCourse) : 0;
  const studentDiscount = form.studentId ? modalDiscounts.find(d => d.studentId === form.studentId) : null;
  const discountedPrice = studentDiscount && coursePrice ? applyPercent(coursePrice, studentDiscount.discountPercent) : 0;
  const discountNote = studentDiscount
    ? `TOP-5 ${studentDiscount.discountPercent}% chegirma (${studentDiscount.periodLabel})`
    : '';

  const applyTopDiscount = () => {
    if (!studentDiscount || !coursePrice || hasOpenDebt) return;
    setUseDiscount(true);
    if (split && !hasOpenDebt) setMonthTotal(discountedPrice);
    setForm(f => ({ ...f, amount: split && !hasOpenDebt ? Math.round(discountedPrice / 2 / 1000) * 1000 : discountedPrice, note: f.note && f.note !== discountNote ? f.note : discountNote }));
  };

  // Oldindan tanlangan o'quvchida chegirma bo'lsa — avtomatik qo'llash
  useEffect(() => {
    if (preselectedStudent && studentDiscount && !studentDiscount.applied && !useDiscount && coursePrice) {
      applyTopDiscount();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentDiscount?.id, coursePrice]);

  // Shu o'quvchining shu oy uchun oldingi to'lovlari (bo'lib to'layotgan bo'lsa — qoldiq)
  const prev = form.studentId ? monthState(payments, form.studentId, form.monthFor) : null;
  const hasOpenDebt = Boolean(prev && prev.due !== null && prev.remaining > 0);
  const alreadyFull = Boolean(prev && prev.parts > 0 && !hasOpenDebt);

  // Qoldiq bor oy tanlansa — summa = qoldiq, to'liq summa = oldingi kelishuv
  useEffect(() => {
    if (hasOpenDebt) {
      setSplit(true);
      setMonthTotal(prev.due);
      setForm(f => ({ ...f, amount: prev.remaining }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.studentId, form.monthFor, hasOpenDebt]);

  const totalNum = Number(monthTotal) || 0;
  const alreadyPaid = prev ? prev.paid : 0;
  const leftAfter = split && totalNum > 0 ? Math.max(0, totalNum - alreadyPaid - (Number(form.amount) || 0)) : 0;

  const toggleSplit = () => {
    if (hasOpenDebt) return; // qoldiq to'lanayotganda doim bo'lib to'lash
    if (!split) {
      // To'liq summa = hozirgi narx (chegirma qo'llangan bo'lsa — chegirmali), to'lov — yarmi
      const full = Number(form.amount) || coursePrice || 0;
      setMonthTotal(full || '');
      setForm(f => ({ ...f, amount: full ? Math.round(full / 2 / 1000) * 1000 : f.amount }));
      setSplit(true);
    } else {
      setForm(f => ({ ...f, amount: Number(monthTotal) || f.amount }));
      setSplit(false);
    }
  };

  const handleStudentChange = (studentId) => {
    const student = students.find(s => s.id === studentId);
    const group = student ? groups.find(g => g.id === student.groupId) : null;
    const course = group?.course || null;
    const price = course ? getDynamicPrice(course) : '';
    setUseDiscount(false);
    setSplit(false);
    setMonthTotal('');
    setForm({ ...form, studentId, amount: price, note: form.note === discountNote ? '' : form.note });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-white rounded-2xl w-full max-w-md mx-4 shadow-2xl max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-center px-6 py-4 border-b sticky top-0 bg-white z-10">
          <h3 className="text-lg font-bold">
            💰 To'lov qabul qilish
            {preselectedStudent && <span className="text-sm text-teal-600 ml-2">— {preselectedStudent.fullName}</span>}
          </h3>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-gray-100">✕</button>
        </div>
        <div className="p-6 space-y-4">
          <div className={`p-3 rounded-xl text-sm ${today <= 5 ? 'bg-green-50 text-green-700' : 'bg-orange-50 text-orange-700'}`}>
            <p className="font-bold mb-1">{today <= 5 ? "🟢 Chegirmali muddat (5-sanagacha)" : "🟠 Oddiy narx (5-sanadan o'tgan)"}</p>
            <div className="text-xs space-y-0.5">
              {courses.map(c => (
                <div key={c.id} className="flex justify-between">
                  <span>{c.icon} {c.name}</span>
                  <span className="font-bold">
                    {formatMoney(getDynamicPrice(c))}
                    {today <= 5 && c.discountPrice ? <span className="text-gray-400 line-through ml-1">{formatMoney(c.price)}</span> : ''}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1">Guruh tanlang</label>
            <select className={ic} value={filterGroup} onChange={e => {
              setFilterGroup(e.target.value);
              setForm({ ...form, studentId: '', amount: '' });
            }}>
              <option value="">Barcha guruhlar</option>
              {groups.map(g => (
                <option key={g.id} value={g.id}>
                  {g.course?.icon} {g.name} — {formatMoney(getDynamicPrice(g.course))}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1">O'quvchi *</label>
            <select className={ic} value={form.studentId} onChange={e => handleStudentChange(e.target.value)}>
              <option value="">Tanlang</option>
              {filteredStudents.filter(s => s.status === 'ACTIVE').map(s => (
                <option key={s.id} value={s.id}>{s.fullName} {s.group ? `(${s.group.name})` : ''}</option>
              ))}
            </select>
          </div>

          {selectedCourse && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold" style={{ background: `${selectedCourse.color}10`, color: selectedCourse.color }}>
              <span className="text-base">{selectedCourse.icon}</span>
              <span>{selectedCourse.name} — {formatMoney(coursePrice)} so'm</span>
              {today <= 5 && selectedCourse.discountPrice && selectedCourse.discountPrice !== selectedCourse.price && (
                <span className="text-gray-400 line-through ml-1">{formatMoney(selectedCourse.price)}</span>
              )}
            </div>
          )}

          {studentDiscount && (
            <div className={`p-3 rounded-xl border text-sm ${studentDiscount.applied ? 'bg-gray-50 border-gray-200' : 'bg-rose-50 border-rose-200'}`}>
              <p className="font-bold text-rose-700 flex items-center gap-1.5">
                <Gift size={16} /> TOP-5 g'olibi — {studentDiscount.discountPercent}% chegirma
              </p>
              <p className="text-xs text-gray-600 mt-1">
                {studentDiscount.periodLabel}da {studentDiscount.rank}-o'rin ({studentDiscount.points} ball) •
                {' '}{studentDiscount.validMonthLabel} to'lovi uchun
              </p>
              {studentDiscount.applied ? (
                <p className="text-xs font-bold text-gray-500 mt-2">✅ Bu chegirma allaqachon qo'llanilgan</p>
              ) : coursePrice ? (
                <div className="flex items-center justify-between gap-2 mt-2">
                  <p className="text-xs">
                    <span className="line-through text-gray-400 mr-1">{formatMoney(coursePrice)}</span>
                    <span className="font-extrabold text-rose-700">{formatMoney(discountedPrice)} so'm</span>
                  </p>
                  <button onClick={applyTopDiscount}
                    className={`text-xs font-bold px-3 py-1.5 rounded-lg ${useDiscount ? 'bg-green-600 text-white' : 'bg-rose-600 text-white hover:bg-rose-700'}`}>
                    {useDiscount ? "✓ Qo'llanmoqda" : `${studentDiscount.discountPercent}% qo'llash`}
                  </button>
                </div>
              ) : null}
            </div>
          )}

          {/* Shu oy uchun oldingi to'lovlar */}
          {hasOpenDebt && (
            <div className="p-3 rounded-xl border border-amber-200 bg-amber-50 text-sm">
              <p className="font-bold text-amber-700">🟡 Bu oy bo'lib to'lanmoqda</p>
              <p className="text-xs text-gray-600 mt-1">
                To'liq summa: <b>{formatMoney(prev.due)}</b> • Oldin to'langan: <b className="text-green-600">{formatMoney(prev.paid)}</b> ({prev.parts} qism)
              </p>
              <p className="text-xs font-bold text-red-600 mt-0.5">Qoldiq (qarz): {formatMoney(prev.remaining)} so'm</p>
            </div>
          )}
          {alreadyFull && (
            <div className="p-3 rounded-xl border border-green-200 bg-green-50 text-xs text-green-700 font-semibold">
              ✅ Bu oy uchun to'lov allaqachon qilingan ({formatMoney(prev.paid)} so'm). Yana qabul qilsangiz — qo'shimcha to'lov bo'ladi.
            </div>
          )}

          {form.studentId && !alreadyFull && (
            <div className={`p-3 rounded-xl border ${split ? 'border-amber-200 bg-amber-50/60' : 'border-gray-200'}`}>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input type="checkbox" checked={split} onChange={toggleSplit} disabled={hasOpenDebt}
                  className="w-4 h-4 accent-amber-500" />
                <span className="text-sm font-semibold text-gray-700">✂️ Bo'lib to'lash</span>
                <span className="text-[11px] text-gray-400">(oyning bir qismi hozir, qolgani keyin)</span>
              </label>
              {split && (
                <div className="mt-3 space-y-2">
                  <div>
                    <label className="block text-xs font-semibold text-gray-600 mb-1">Oylik to'liq summa</label>
                    <input className={ic} type="number" value={monthTotal} disabled={hasOpenDebt}
                      onChange={e => setMonthTotal(e.target.value)} placeholder="Masalan: 450000" />
                  </div>
                  {totalNum > 0 && (
                    <div className="flex justify-between text-xs font-semibold px-1">
                      <span className="text-green-600">
                        To'lanadi: {formatMoney(alreadyPaid + (Number(form.amount) || 0))} / {formatMoney(totalNum)}
                      </span>
                      <span className={leftAfter > 0 ? 'text-red-600' : 'text-green-600'}>
                        {leftAfter > 0 ? `Qarz qoladi: ${formatMoney(leftAfter)}` : "✅ To'liq yopiladi"}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-600 mb-1">{split ? "Hozir to'lanayotgan *" : 'Summa *'}</label>
              <input className={ic} type="number" value={form.amount}
                onChange={e => setForm({ ...form, amount: e.target.value })}
                placeholder={coursePrice ? String(coursePrice) : "Summa"} />
              {selectedCourse && !split && (
                <div className="flex gap-1 mt-1 flex-wrap">
                  {selectedCourse.discountPrice && selectedCourse.discountPrice !== selectedCourse.price && (
                    <button onClick={() => setForm({ ...form, amount: selectedCourse.discountPrice })}
                      className="text-xs px-2 py-1 bg-green-50 text-green-700 rounded-lg hover:bg-green-100">
                      {formatMoney(selectedCourse.discountPrice)}
                    </button>
                  )}
                  <button onClick={() => setForm({ ...form, amount: selectedCourse.price })}
                    className="text-xs px-2 py-1 bg-orange-50 text-orange-700 rounded-lg hover:bg-orange-100">
                    {formatMoney(selectedCourse.price)}
                  </button>
                </div>
              )}
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 mb-1">To'lov turi</label>
              <select className={ic} value={form.paymentMethod} onChange={e => setForm({ ...form, paymentMethod: e.target.value })}>
                <option value="CASH">💵 Naqd</option>
                <option value="CLICK">📱 Click</option>
                <option value="PAYME">📱 Payme</option>
                <option value="BANK_TRANSFER">🏦 Bank</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-600 mb-1">Qaysi oy uchun</label>
              <input className={ic} type="month" value={form.monthFor}
                onChange={e => { setUseDiscount(false); setForm({ ...form, monthFor: e.target.value }); }} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-600 mb-1">Izoh</label>
              <input className={ic} value={form.note}
                onChange={e => setForm({ ...form, note: e.target.value })} placeholder="Qo'shimcha" />
            </div>
          </div>

          <label className="flex items-start gap-2 cursor-pointer select-none p-3 rounded-xl border border-gray-200">
            <input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} className="w-4 h-4 mt-0.5 accent-teal-600" />
            <span className="text-sm">
              <span className="font-semibold text-gray-700">📱 Ota-onaga SMS yuborish</span>
              <span className="block text-[11px] text-gray-400">
                {selectedStudent?.parentPhone ? selectedStudent.parentPhone : "Telefon raqami yo'q"} • "…{form.monthFor ? ['yanvar','fevral','mart','aprel','may','iyun','iyul','avgust','sentabr','oktabr','noyabr','dekabr'][Number(form.monthFor.slice(5, 7)) - 1] : ''} oyi to'lovi qabul qilindi"
                {' '}• botga ulangan ota-onaga Telegram'da ham
              </span>
            </span>
          </label>

          <div className="flex justify-end gap-3">
            <button onClick={onClose}
              className="px-5 py-2.5 bg-gray-100 text-gray-700 rounded-xl text-sm font-semibold">Bekor</button>
            <button onClick={() => {
              if (!form.studentId) { toast.error("O'quvchi tanlang!"); return; }
              if (!form.amount || Number(form.amount) <= 0) { toast.error("Summani kiriting!"); return; }
              const markDiscount = useDiscount && studentDiscount && !studentDiscount.applied ? studentDiscount : null;
              if (split) {
                if (!totalNum) { toast.error("Oylik to'liq summani kiriting!"); return; }
                if (alreadyPaid + Number(form.amount) > totalNum) {
                  toast.error(`To'lov qoldiqdan (${formatMoney(Math.max(0, totalNum - alreadyPaid))}) oshib ketdi!`); return;
                }
              }
              onSave({ ...form, amount: Number(form.amount), notify, ...(split ? { monthTotal: totalNum } : {}) }, markDiscount);
            }}
              className="px-5 py-2.5 bg-teal-600 text-white rounded-xl text-sm font-semibold hover:bg-teal-700">
              Qabul qilish
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

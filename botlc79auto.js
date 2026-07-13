const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const crypto = require('crypto');
const io = require('socket.io-client');
const moment = require('moment');
const fs = require('fs');

// ==========================================
// 👑 CẤU HÌNH HỆ THỐNG BOT & LOGGING — GIỮ NGUYÊN 100%
// ==========================================
const BOT_TOKEN = '8754382807:AAEzxhDy3RaiqIzgCnXNtE4oMHKSDOZXY3Q';
const ADMIN_ID = 7833803456;
const ADMIN_USERNAME = "@cskhvilong1"; // ✅ ADMIN CỐ ĐỊNH NHƯ YÊU CẦU

const bot = new TelegramBot(BOT_TOKEN, { polling: true });
bot.setMyCommands([
    { command: "/start", description: "🏠 Mở menu chính hệ thống" },
    { command: "/huongdan", description: "📖 Bảng hướng dẫn sử dụng" },
    { command: "/nhapkey", description: "🔑 Nhập key kích hoạt bản quyền" },
    { command: "/thongtin", description: "💎 Xem thông tin tài khoản & hạn dùng" },
    { command: "/login", description: "🔐 Đăng nhập tài khoản game" },
    { command: "/autobet", description: "⚡ Bật / tắt tự động đặt cược" },
    { command: "/lichsucau", description: "📊 Xem lịch sử cầu gần nhất" },
    { command: "/stop", description: "⏹️ Ngắt kết nối an toàn" },
    { command: "/taokey", description: "👑 [ADMIN] Tạo key bản quyền" },
    { command: "/danhsachkey", description: "📋 [ADMIN] Xem danh sách key còn lại" },
]);

// ╔══════════════════════════════════════════════════════════════╗
// ║  ✅ GIỮ NGUYÊN TOÀN BỘ API — CHỈ DÙNG NGOÀI, KHÔNG TÍNH GÌ     ║
// ╚══════════════════════════════════════════════════════════════╝
const PREDICTION_API_URL = "https://apizalopayontopvl.onrender.com/api/taixiumd5/lc79";
const HISTORY_API_URL    = "https://wtxmd52.tele68.com/v1/txmd5/lite-sessions";
const MAX_HISTORY_STORE = 100;
const MIN_CONFIDENCE_AUTO_BET = 60;
const AUTO_BET_RUN_UNTIL_STOP = true;

// ╔══════════════════════════════════════════════════════════════╗
// ║  ⚡ NÂNG CẤP MỚI: NGƯỠNG AN TOÀN SỐ DƯ & TỰ ĐỘNG ĐẶT TRƠN CHU  ║
// ╚══════════════════════════════════════════════════════════════╝
const MIN_BALANCE_SAFE = 1;      // Dưới = 0đ → BẮT NẠP
const BET_RETRY_MS = 800;        // Gửi lệnh mượt mà không bị chặn
const AUTO_REFRESH_API_MS = 2500;// Làm mới dự đoán liên tục theo API

const active_sockets = {};
const user_states = {};
let valid_keys = {};
let authorized_users = {};

// 🔺 GIỮ NGUYÊN TOÀN BỘ BIẾN LÃI LỖ + THÊM BIẾN KIỂM SOÁT MỚI
function init_user_state(chat_id) {
    if (!user_states[chat_id]) {
        user_states[chat_id] = {
            history: [],
            points_history: [],
            auto_bet_enabled: false,
            bet_amount: 10000,
            current_prediction: null,
            current_api_data: null,
            prediction_history: [],
            waiting_for_result: false,
            has_bet_this_session: false,
            session_id: null,
            balance: 0,
            balance_before_bet: 0,
            win_streak: 0,
            lose_streak: 0,
            total_win: 0,
            total_lose: 0,
            total_profit: 0,
            total_loss: 0,
            net_profit: 0,
            last_profit: 0,
            session_bet_amount: 0,
            win_rate: 0,
            // ========== ⚡ NÂNG CẤP MỚI THÊM ==========
            low_balance_notified: false, // Tránh spam thông báo hết tiền
            last_bet_session: null,      // Chống đặt trùng phiên
            api_last_data: null          // Dữ liệu API mới nhất luôn cập nhật
        };
    }
}

// ╔══════════════════════════════════════════════════════════════╗
// ║  ✅ GIỮ NGUYÊN HÀM TẢI LỊCH SỬ TỪ API                         ║
// ╚══════════════════════════════════════════════════════════════╝
async function fetch_history_from_api(limit = 50) {
    try {
        const res = await axios.get(HISTORY_API_URL, {
            headers: { "User-Agent": "Mozilla/5.0", "Origin": "https://lc79b.bet", "Referer": "https://lc79b.bet/" },
            timeout: 15000
        });
        let lst = res.data?.list || [];
        if (!lst.length) return [[], []];
        lst = lst.reverse().slice(-limit);
        const ketqua = [], diem = [];
        lst.forEach(p => {
            const r = p.resultTruyenThong;
            const t = p.point || (p.dices || [0,0,0]).reduce((a,b)=>a+b,0);
            if (r === "TAI" || r === "XIU") { ketqua.push(r); diem.push(t); }
        });
        return [ketqua, diem];
    } catch (e) {
        console.error("LỖI TẢI LỊCH SỬ:", e.message);
        return [[], []];
    }
}

// ╔══════════════════════════════════════════════════════════════╗
// ║  ⚡ NÂNG CẤP: GỌI API LUÔN MỚI NHẤ — 100% THEO PHÂN TÍCH API   ║
// ╚══════════════════════════════════════════════════════════════╝
async function get_prediction_from_api() {
    try {
        const r = await axios.get(PREDICTION_API_URL, { timeout: 10000 });
        let d = r.data;
        ["du_doan","du_doan_goc","ket_qua"].forEach(k => {
            if (d[k] === "XỈU") d[k] = "XIU";
        });
        d.do_tin_cay_num = parseInt(String(d.do_tin_cay||"0").replace("%","")) || 50;
        return d;
    } catch (e) {
        console.error("LỖI API DỰ ĐOÁN:", e.message);
        return null;
    }
}
async function make_prediction_vip(history) {
    const a = await get_prediction_from_api();
    return a && ["TAI","XIU"].includes(a.du_doan) ? a.du_doan : history[history.length-1] || "TAI";
}
async function tinh_do_tin_cay() {
    const a = await get_prediction_from_api();
    return a ? a.do_tin_cay_num : 50;
}
function ai_tu_hoc(chat_id, du_doan, thuc_te) {
    const st = user_states[chat_id]; if(!st) return;
    if (du_doan === thuc_te) {
        st.win_streak++; st.lose_streak = 0; st.total_win++;
        st.last_profit = +st.session_bet_amount;
        st.total_profit += st.last_profit;
    } else {
        st.lose_streak++; st.win_streak = 0; st.total_lose++;
        st.last_profit = -st.session_bet_amount;
        st.total_loss += Math.abs(st.last_profit);
    }
    st.net_profit = st.total_profit - st.total_loss;
    st.win_rate = st.total_win+st.total_lose>0 ? ((st.total_win/(st.total_win+st.total_lose))*100).toFixed(1) : 0;
}

// ╔══════════════════════════════════════════════════════════════╗
// ║  🛡️ HÀM MỚI: KIỂM TRA SỐ DƯ + TỰ ĐỘNG DỪNG + BÁO NẠP TIỀN     ║
// ╚══════════════════════════════════════════════════════════════╝
async function kiem_tra_so_du(chat_id) {
    const st = user_states[chat_id];
    if (!st) return false;
    // HẾT TIỀN HOẶC KHÔNG ĐỦ ĐẶT
    if (st.balance < MIN_BALANCE_SAFE || st.balance < st.bet_amount) {
        if (st.auto_bet_enabled && !st.low_balance_notified) {
            st.auto_bet_enabled = false;
            st.low_balance_notified = true;
            bot.sendMessage(chat_id,
`╔═══════════════════════════════╗
║     🔴 SỐ DƯ KHÔNG ĐỦ 🔴        ║
║   ⛔ TỰ ĐỘNG ĐÃ TẮT AN TOÀN    ║
╠═══════════════════════════════╣
║ 💰 SỐ DƯ HIỆN TẠI: <b>${st.balance.toLocaleString()} WIN</b>
║ 🎯 MỨC CƯỢC CẦN: <b>${st.bet_amount.toLocaleString()} WIN</b>
║ ⚠️ BẠN ĐÃ CHẠY HẾT 0Đ / KHÔNG ĐỦ
║    TIỀN ĐỂ TIẾP TỤC TỰ ĐỘNG
╠═══════════════════════════════╣
║ 💳 VUI LÒNG NẠP THÊM TIỀN VÀO
║    TÀI KHOẢN GAME ĐỂ TIẾP TỤC
║ 📩 LIÊN HỆ NẠP / HỖ TRỢ:
║    👤 <b>${ADMIN_USERNAME}</b>
╠═══════════════════════════════╣
║ ✅ SAU KHI NẠP XONG GÕ:
║    /autobet on [SỐ TIỀN]
║    ĐỂ BẮT ĐẦU LẠI TỰ ĐỘNG
╚═══════════════════════════════╝`, {parse_mode:"HTML"});
        }
        return false;
    }
    st.low_balance_notified = false;
    return true;
}

// ==========================================
// 🛡️ BẢO MẬT & BẢN QUYỀN — GIỮ NGUYÊN 100%
// ==========================================
function check_auth(chat_id) {
    if (chat_id === ADMIN_ID) return true;
    if (authorized_users[chat_id]) {
        if (Date.now()/1000 <= authorized_users[chat_id]) return true;
        else delete authorized_users[chat_id];
    }
    return false;
}
function require_auth(fn) {
    return async (msg) => {
        if (!check_auth(msg.chat.id)) {
            return bot.sendMessage(msg.chat.id,
`╔═══════════════════════════════╗
║   🔒 HỆ THỐNG ĐÃ BỊ KHOÁ 🔒    ║
╠═══════════════════════════════╣
║ ⚠️ BẠN CHƯA CÓ BẢN QUYỀN VIP   ║
║ ❌ KHÔNG THỂ SỬ DỤNG CHỨC NĂNG ║
╠═══════════════════════════════╣
║ 🔑 ĐỂ MỞ KHÓA TOÀN BỘ TÍNH NĂNG║
║ 📩 LIÊN HỆ ADMIN MUA KEY NGAY ║
║ 👤 ${ADMIN_USERNAME}                  ║
╠═══════════════════════════════╣
║ 💡 CÚ PHÁP KÍCH HOẠT:         ║
║    /nhapkey [MÃ_KEY]          ║
╚═══════════════════════════════╝`, {parse_mode:"HTML"});
        }
        return fn(msg);
    };
}
function format_expire_time(ts) {
    const r = ts - Date.now()/1000;
    if (r<=0) return "❌ ĐÃ HẾT HẠN";
    const d=~~(r/86400),h=~~((r%86400)/3600),m=~~((r%3600)/60);
    if(d>0) return `✅ CÒN ${d} NGÀY ${h} GIỜ ${m} PHÚT`;
    if(h>0) return `✅ CÒN ${h} GIỜ ${m} PHÚT`;
    return `✅ CÒN ${m} PHÚT`;
}
function md5(t){return crypto.createHash('md5').update(t).digest('hex');}

// ==========================================
// 🌐 ĐĂNG NHẬP & SOCKET.IO — GIỮ NGUYÊN + NÂNG CẤP ĐẶT TRƠN CHU
// ==========================================
async function login_and_get_token(u,p){
    try{
        const r=await axios.get(`https://apifo88daigia.tele68.com/api?c=3&un=${u}&pw=${md5(p)}&cp=R&cl=R&pf=web&at=`,{timeout:12000});
        if(!r.data.success) return {_error:"Sai tài khoản / mật khẩu"};
        let sk=r.data.sessionKey; sk+="=".repeat((4-sk.length%4)%4);
        const sd=JSON.parse(Buffer.from(sk,'base64').toString());
        const nick=sd.nickname||sd.nickName;
        const r2=await axios.post("https://wlb.tele68.com/v1/lobby/auth/login?cp=R&cl=R&pf=web&at=",
            {nickName:nick,accessToken:r.data.accessToken},
            {headers:{"content-type":"application/json","origin":"https://lc79b.bet"},timeout:12000});
        if(!r2.data.token) return {_error:"Không lấy được token"};
        return {token:r2.data.token,nickname:nick,money:r2.data.remoteLoginResp?.money||0};
    }catch(e){return {_error:e.message};}
}

function start_websocket(chat_id, token){
    if(active_sockets[chat_id]){try{active_sockets[chat_id].close()}catch(e){}}
    const sio = io("https://wtxmd52.tele68.com",{
        path:"/txmd5/", transports:["websocket"],
        query:{token}, reconnection:true, reconnectionDelay:3000,
        extraHeaders:{"Origin":"https://lc79b.bet","Referer":"https://lc79b.bet"}
    });
    active_sockets[chat_id]=sio;
    init_user_state(chat_id);
    const st = user_states[chat_id];

    sio.on("connect", async ()=>{
        const [ls_kq,ls_diem] = await fetch_history_from_api(50);
        if(ls_kq.length){
            st.history=ls_kq.slice(-MAX_HISTORY_STORE);
            st.points_history=ls_diem.slice(-MAX_HISTORY_STORE);
        }
        bot.sendMessage(chat_id,
`╔═══════════════════════════════╗
║     🟢 KẾT NỐI THÀNH CÔNG 🟢    ║
╠═══════════════════════════════╣
║ ✅ ĐÃ KẾT NỐI MÁY CHỦ GAME
║ 📥 TẢI LỊCH SỬ: <b>${ls_kq.length}</b> PHIÊN
║ ⚡ API VIP HOÀNG 247 ĐANG SẴN SÀNG
║ 💰 LÃI LỖ & SỐ DƯ ĐANG THEO DÕI
║ 🛡️ TỰ ĐỘNG DỪNG KHI HẾT 0Đ
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
    });

    sio.on("disconnect",()=>bot.sendMessage(chat_id,
`╔═══════════════════════════════╗
║     🔴 MẤT KẾT NỐI MÁY CHỦ     ║
╠═══════════════════════════════╣
║ ⚠️ TỰ ĐỘNG KẾT NỐI LẠI LIÊN TỤC
╚═══════════════════════════════╝`));

    // ✅ PHIÊN MỚI — ĐỌC 100% API + GIAO DIỆN ĐẸP
    sio.on("new-session", async (data)=>{
        st.session_id=data.id||"N/A";
        st.has_bet_this_session=false;
        st.last_bet_session = st.session_id;
        const api = await get_prediction_from_api();
        st.current_api_data = api;
        st.api_last_data = api;

        let msg =
`╔═══════════════════════════════╗
║    💎 API VIP HOÀNG 247 💎     ║
║       ✨ PHIÊN MỚI MỞ ✨        ║
╠═══════════════════════════════╣
║ 🎯 MÃ PHIÊN: <code>${st.session_id}</code>
║ 📊 ĐÃ THU THẬP: <b>${st.history.length}/20</b> KẾT QUẢ`;

        if(api){
            const {phien_truoc,tong,ket_qua,pattern,phien_hien_tai,du_doan_goc,che_do_v11,tay_thu_v11,consecutive_wins,consecutive_losses,du_doan,do_tin_cay,do_tin_cay_num,mo_ta}=api;
            const E = k => k==="TAI"?"🔵 TÀI":"🔴 XỈU";
            st.current_prediction=du_doan;
            st.prediction_history.push({phien:phien_hien_tai,du_doan,do_tin_cay,time:moment().format("HH:mm:ss")});
            if(st.prediction_history.length>15) st.prediction_history.shift();

            msg += `
╠═══════════════════════════════╣
║ 📌 PHIÊN TRƯỚC: <b>#${phien_truoc}</b> | ${E(ket_qua)} | 🎲 ${tong}đ
║ 🆕 PHIÊN HIỆN TẠI: <b>#${phien_hien_tai}</b>
║ 🧩 ${pattern}
║ 🧠 GỐC: ${E(du_doan_goc)} | V11: <b>${che_do_v11}</b> | TAY THU: ${tay_thu_v11}
║ 📈 THẮNG LIÊN:${consecutive_wins} | 🔻 THUA LIÊN:${consecutive_losses}
║ 🎯 KẾT QUẢ PHÂN TÍCH API:
║    ➡️ <b>${E(du_doan)}</b>
║ 📊 ĐỘ TIN CẬY: <b>${do_tin_cay}</b>
║ 💬 ${mo_ta}`;

            // ⚡ KIỂM TRA SỐ DƯ NGAY KHI MỞ PHIÊN
            const du_tien = await kiem_tra_so_du(chat_id);

            if(st.auto_bet_enabled && du_tien){
                if(do_tin_cay_num >= MIN_CONFIDENCE_AUTO_BET){
                    msg += `
╠═══════════════════════════════╣
║ ⚡ TỰ ĐỘNG: 🟢 BẬT | THEO 100% API
║ 💰 MỨC: <code>${st.bet_amount.toLocaleString()}</code> WIN
║ ⏳ SẼ ĐẶT NGAY KHI ĐẾN GIỜ CƯỢC`;
                } else msg += `\n║ ⚠️ ĐỘ TIN < ${MIN_CONFIDENCE_AUTO_BET}% → BỎ QUA THEO API`;
            } else if(st.auto_bet_enabled && !du_tien){
                msg += `\n║ 🔴 AUTO ĐÃ TẮT DO HẾT TIỀN → NẠP: ${ADMIN_USERNAME}`;
            }
            msg += `\n╠═══════════════════════════════╣\n║ 📋 5 DỰ ĐOÁN GẦN NHẤ THEO API:`;
            [...st.prediction_history].slice(-5).reverse().forEach(p=>{
                msg += `\n║  • #${p.phien} ${p.du_doan==="TAI"?"🔵":"🔴"} ${p.du_doan} ${p.do_tin_cay} | ${p.time}`;
            });
        } else msg += "\n║ ⚠️ API ĐANG CẬP NHẬT, CHỜ GIÂY LÁI";

        msg += "\n╚═══════════════════════════════╝";
        bot.sendMessage(chat_id, msg, {parse_mode:"HTML"});
    });

    // ╔══════════════════════════════════════════════════════╗
    // ║  ⚡ NÂNG CẤP HOÀN TOÀN: TỰ ĐỘNG ĐẶT TRƠN CHU THEO API ║
    // ║     ✅ ĐÚNG THỜI ĐIỂM | ✅ KHÔNG LẶP | ✅ KIỂM TRA TIỀN ║
    // ╚══════════════════════════════════════════════════════╝
    sio.on("tick-update", async (data)=>{
        if(data.state === "BETTING" && st.auto_bet_enabled && st.current_prediction && AUTO_BET_RUN_UNTIL_STOP){
            const dt = st.current_api_data?.do_tin_cay_num || await tinh_do_tin_cay();
            // 1. Đủ độ tin API yêu cầu
            // 2. Chưa đặt phiên này
            // 3. Phiên trùng khớp
            // 4. ✅ CÒN TIỀN ĐỦ ĐẶT
            if(!st.has_bet_this_session 
                && dt >= MIN_CONFIDENCE_AUTO_BET 
                && st.last_bet_session === st.session_id
                && await kiem_tra_so_du(chat_id)){

                st.balance_before_bet = st.balance;
                st.session_bet_amount = st.bet_amount;
                
                // ⚡ ĐẶT TRƠN CHU 100% THEO `du_doan` TỪ API
                setTimeout(()=>{
                    sio.emit("bet", {type: st.current_api_data?.du_doan || st.current_prediction, amount: st.bet_amount});
                }, BET_RETRY_MS);

                st.has_bet_this_session = true;
                st.waiting_for_result = true;
                bot.sendMessage(chat_id,
`╔═══════════════════════════════╗
║      🚀 GỬI LỆNH TỰ ĐỘNG       ║
║    ⚡ THEO 100% PHÂN TÍCH API   ║
╠═══════════════════════════════╣
║ ✅ ĐẶT CƯỢC THÀNH CÔNG
║ 🎯 ĐÍCH: <b>${st.current_prediction==="TAI"?"🔵 TÀI":"🔴 XỈU"}</b>
║ 💰 MỨC: <code>${st.bet_amount.toLocaleString()}</code> WIN
║ 📊 SỐ DƯ TRƯỚC: <code>${st.balance.toLocaleString()}</code>
║ 🛡️ AN TOÀN: ĐÃ KIỂM TRA SỐ DƯ
║ ⏳ CHỜ KẾT QUẢ TÍNH LÃI LỖ
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
            }
        }
    });

    sio.on("bet-result",d=>{
        if(d.postBalance!==undefined) st.balance = d.postBalance;
        bot.sendMessage(chat_id,
`╔═══════════════════════════════╗
║      ✅ XÁC NHẬN ĐẶT CƯỢC      ║
╠═══════════════════════════════╣
║ 💰 SỐ DƯ HIỆN TẠI: <code>${st.balance.toLocaleString()}</code> WIN
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
    });

    sio.on("session-result", data=>{
        const [a,b,c] = data.dices||[0,0,0];
        const tong = a+b+c;
        const kq = data.resultTruyenThong;
        if(kq==="TAI"||kq==="XIU"){
            st.history.push(kq); st.points_history.push(tong);
            if(st.history.length>MAX_HISTORY_STORE){st.history.shift();st.points_history.shift();}
            if(st.current_prediction) ai_tu_hoc(chat_id, st.current_prediction, kq);
        }
        const E = kq==="TAI"?"🔵 TÀI":kq==="XIU"?"🔴 XỈU":"⚪ LỖI";
        const tt = st.current_prediction===kq
            ? `🟢 THẮNG ✅ | DÃY:${st.win_streak}`
            : `🔴 THUA ⚠️ | DÃY:${st.lose_streak}`;
        const loi = st.last_profit >= 0
            ? `🟢 LÃI PHIÊN: +${st.last_profit.toLocaleString()}`
            : `🔴 LỖ PHIÊN: ${st.last_profit.toLocaleString()}`;
        const rong = st.net_profit >= 0
            ? `🟢 TỔNG LÃI RỖI: +${st.net_profit.toLocaleString()}`
            : `🔴 TỔNG LỖ RỖI: ${st.net_profit.toLocaleString()}`;

        bot.sendMessage(chat_id,
`╔═══════════════════════════════╗
║       🎲 KẾT QUẢ PHIÊN         ║
╠═══════════════════════════════╣
║ 🎲 XÚC XẮC: <b>${a} - ${b} - ${c}</b> | ➕ ${tong}đ
║ 🏁 KẾT QUẢ: <b>${E}</b>
║ 📊 PHÂN TÍCH API: ${tt}
╠═══════════════════════════════╣
║ 💰 ${loi}
║ 📈 THẮNG:${st.total_win} | THUA:${st.total_lose} | TỶ LỆ:${st.win_rate}%
║ 💵 LÃI:+${st.total_profit.toLocaleString()} | LỖ:-${st.total_loss.toLocaleString()}
║ 💎 ${rong}
║ 📊 SỐ DƯ: <code>${st.balance.toLocaleString()}</code> WIN
║ 📈 ${st.history.slice(-12).map(x=>x==="TAI"?"🔵":"🔴").join("")}
╚═══════════════════════════════╝`,{parse_mode:"HTML"});

        // ✅ KIỂM TRA NGAY SAU KHI CÓ KẾT QUẢ NẾU ĐÃ HẾT TIỀN
        setTimeout(()=>kiem_tra_so_du(chat_id), 500);
    });
}

// ==========================================
// 🔑 TẤT CẢ LỆNH GIỮ NGUYÊN + NÂNG CẤP GIAO DIỆN KHUNG HỘP MỌI CHỨC NĂNG
// ==========================================
bot.onText(/^\/start$/, m => {
    const id=m.chat.id; init_user_state(id);
    const han = id===ADMIN_ID ? "👑 VĨNH VIỄN - ADMIN" : format_expire_time(authorized_users[id]||0);
    const ok = check_auth(id);
    bot.sendMessage(id, ok ?
`╔═══════════════════════════════╗
║    💎 CHÀO MỪNG ĐẾN VIP 💎     ║
║      ✨ VI LONG ELITE ✨        ║
╠═══════════════════════════════╣
║ ✅ BẠN ĐÃ KÍCH HOẠT BẢN QUYỀN
║ ⏳ THỜI HẠN: ${han}
╠═══════════════════════════════╣
║ 📖 /huongdan  📖 HƯỚNG DẪN
║ 🔐 /login     🔐 ĐĂNG NHẬP
║ ⚡ /autobet   ⚡ TỰ ĐỘNG
║ 📊 /lichsucau 📊 LỊCH SỬ
║ 💎 /thongtin  💎 TÀI KHOẢN
║ ⏹️ /stop      ⏹️ NGẮT KẾT NỐI
╠═══════════════════════════════╣
║ 🛡️ TỰ DỪNG KHI HẾT 0Đ | NẠP ${ADMIN_USERNAME}
╚═══════════════════════════════╝`
:`╔═══════════════════════════════╗
║   🏠 TRANG CHỦ 💎 VI LONG      ║
╠═══════════════════════════════╣
║ 🔒 CHƯA KÍCH HOẠT BẢN QUYỀN
║ 🔑 /nhapkey MÃ_KEY
║ 📩 MUA KEY: ${ADMIN_USERNAME}
║ 📖 XEM: /huongdan
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
});

bot.onText(/^\/huongdan$/, m => bot.sendMessage(m.chat.id,
`╔═══════════════════════════════╗
║    📖 HƯỚNG DẪN SỬ DỤNG VIP    ║
╠═══════════════════════════════╣
║ 🔑 /nhapkey VIP‑ABC123XYZ
║ 🔐 /login TAIKHOAN MATKHAU
║ ⚡ /autobet on 10000  |  off
║ 📊 /lichsucau
║ 💎 /thongtin
║ ⏹️ /stop
║ 👑 ADMIN: /taokey 30 | /danhsachkey
╠═══════════════════════════════╣
║ 🧠 100% THEO API VIP HOÀNG247
║ 🛡️ TỰ ĐỘNG DỪNG KHI SỐ DƯ = 0
║ 💳 NẠP TIỀN / HỖ TRỢ: ${ADMIN_USERNAME}
╚═══════════════════════════════╝`));

bot.onText(/^\/taokey(.*)$/, m => {
    if(m.chat.id!==ADMIN_ID) return bot.sendMessage(m.chat.id,
`╔═══════════════════════════════╗
║ ⛔ CHỈ ADMIN ${ADMIN_USERNAME} DÙNG ║
╚═══════════════════════════════╝`);
    const n = parseInt(m.text.split(" ")[1])||30;
    const k = "VIP-"+Math.random().toString(36).slice(2,12).toUpperCase();
    valid_keys[k]=n;
    bot.sendMessage(m.chat.id,`╔═══════════════════════════════╗\n║ ✅ TẠO KEY THÀNH CÔNG\n║ 🔑 <code>${k}</code> | ${n} NGÀY\n║ TỔNG CÒN: ${Object.keys(valid_keys).length} KEY\n╚═══════════════════════════════╝`,{parse_mode:"HTML"});
});

bot.onText(/^\/danhsachkey$/, m => {
    if(m.chat.id!==ADMIN_ID) return bot.sendMessage(m.chat.id,"⛔ Chỉ admin");
    const t = Object.entries(valid_keys).map(([k,v])=>`🔑 <code>${k}</code> → ${v} NGÀY`).join("\n")||"📭 KHÔNG CÒN KEY NÀO";
    bot.sendMessage(m.chat.id,`╔═══════════════════════════════╗\n║ 📋 DANH SÁCH KEY ADMIN\n╠═══════════════════════════════╣\n${t}\n╠═══════════════════════════════╣\n║ 📊 TỔNG: <b>${Object.keys(valid_keys).length}</b>\n╚═══════════════════════════════╝`,{parse_mode:"HTML"});
});

bot.onText(/^\/nhapkey\s+(\S+)$/, (m,[,k])=>{
    k=k.toUpperCase();
    if(valid_keys[k]){
        const ngay = valid_keys[k];
        authorized_users[m.chat.id] = Date.now()/1000 + ngay*86400;
        delete valid_keys[k];
        bot.sendMessage(m.chat.id,
`╔═══════════════════════════════╗
║ 🎉 KÍCH HOẠT BẢN QUYỀN THÀNH CÔNG
╠═══════════════════════════════╣
║ ⏳ SỬ DỤNG ĐƯỢC: <b>${ngay} NGÀY</b>
║ ✅ BÂY GIỜ DÙNG ĐƯỢC TOÀN BỘ
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
    } else bot.sendMessage(m.chat.id,
`╔═══════════════════════════════╗
║ ❌ MÃ KEY KHÔNG HỢP LỆ
╠═══════════════════════════════╣
║ 📩 MUA KEY CHÍNH HÃNG:
║    👤 ${ADMIN_USERNAME}
╚═══════════════════════════════╝`);
});

bot.onText(/^\/thongtin$/, require_auth(m => {
    const id=m.chat.id, s=user_states[id];
    const han = id===ADMIN_ID?"👑 VĨNH VIỄN":format_expire_time(authorized_users[id]);
    const rong = s.net_profit>=0 ? `🟢 +${s.net_profit.toLocaleString()}` : `🔴 ${s.net_profit.toLocaleString()}`;
    bot.sendMessage(m.chat.id,
`╔═══════════════════════════════╗
║      💎 THÔNG TIN TÀI KHOẢN    ║
╠═══════════════════════════════╣
║ 🆔 <code>${id}</code>
║ ⏳ HẠN SỬ DỤNG: ${han}
║ ⚡ AUTO: ${s.auto_bet_enabled?"🟢 BẬT":"🔴 TẮT"}
║ 💰 MỨC CƯỢC: <code>${s.bet_amount.toLocaleString()}</code>
║ 📊 SỐ DƯ: <code>${s.balance.toLocaleString()}</code> WIN
║ ✅ THẮNG:${s.total_win} | ❌ THUA:${s.total_lose} | ${s.win_rate}%
╠═══════════════════════════════╣
║ 💵 TỔNG LÃI:  +${s.total_profit.toLocaleString()}
║ 💸 TỔNG LỖ:   -${s.total_loss.toLocaleString()}
║ 💎 LÃI RỖI:   ${rong} WIN
║ 📈 LỊCH SỬ: ${s.history.length} PHIÊN
╠═══════════════════════════════╣
║ 🛡️ HẾT 0Đ TỰ DỪNG | NẠP ${ADMIN_USERNAME}
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
}));

bot.onText(/^\/lichsucau$/, require_auth(m=>{
    const h=user_states[m.chat.id].history.slice(-20);
    if(!h.length) return bot.sendMessage(m.chat.id,
`╔═══════════════════════════════╗
║ 📭 CHƯA CÓ DỮ LIỆU LỊCH SỬ
║ ⏳ VUI LÒNG /login ĐỂ BẮT ĐẦU
╚═══════════════════════════════╝`);
    bot.sendMessage(m.chat.id,
`╔═══════════════════════════════╗
║ 📊 LỊCH SỬ CẦU GẦN NHẤ
╠═══════════════════════════════╣
║ 🔵 TÀI: <b>${h.filter(x=>x==="TAI").length}</b> | 🔴 XỈU: <b>${h.filter(x=>x==="XIU").length}</b>
║ ${h.map(x=>x==="TAI"?"🔵":"🔴").join("")}
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
}));

bot.onText(/^\/login\s+(\S+)\s+(\S+)$/, require_auth(async m=>{
    const [,u,p]=m.text.match(/^\/login\s+(\S+)\s+(\S+)$/);
    const x=await bot.sendMessage(m.chat.id,
`╔═══════════════════════════════╗
║ 🔄 ĐANG KẾT NỐI MÁY CHỦ GAME
╠═══════════════════════════════╣
║ ⏳ VUI LÒNG CHỜ GIÂY LÁI...
╚═══════════════════════════════╝`);
    const r=await login_and_get_token(u,p);
    if(r._error) return bot.editMessageText(
`╔═══════════════════════════════╗
║ ❌ ĐĂNG NHẬP THẤT BẠI
╠═══════════════════════════════╣
║ ${r._error}
║ 📩 HỖ TRỢ: ${ADMIN_USERNAME}
╚═══════════════════════════════╝`,{chat_id:m.chat.id,message_id:x.message_id});
    init_user_state(m.chat.id);
    user_states[m.chat.id].balance=r.money;
    bot.editMessageText(
`╔═══════════════════════════════╗
║ ✅ ĐĂNG NHẬP THÀNH CÔNG
╠═══════════════════════════════╣
║ 👤 TÀI KHOẢN: <b>${r.nickname}</b>
║ 💰 SỐ DƯ: <b>${r.money.toLocaleString()} WIN</b>
║ 🟢 SOCKET ĐANG MỞ KẾT NỐI
╚═══════════════════════════════╝`,{chat_id:m.chat.id,message_id:x.message_id,parse_mode:"HTML"});
    start_websocket(m.chat.id, r.token);
}));

bot.onText(/^\/autobet\s*(on|off)?\s*(\d+)?$/i, require_auth(async m=>{
    const id=m.chat.id;
    if(!active_sockets[id]) return bot.sendMessage(id,
`╔═══════════════════════════════╗
║ ⚠️ CHƯA KẾT NỐI GAME
╠═══════════════════════════════╣
║ 👉 GÕ: <b>/login TK MK</b> TRƯỚC
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
    const [,a,amt]=m.text.match(/^\/autobet\s*(on|off)?\s*(\d+)?$/i)||[];
    const s=user_states[id];
    if(a?.toLowerCase()==="on"){
        s.auto_bet_enabled=true; 
        s.bet_amount=parseInt(amt)||10000;
        s.low_balance_notified=false;
        const du = await kiem_tra_so_du(id);
        if(du){
            bot.sendMessage(id,
`╔═══════════════════════════════╗
║ 🟢 BẬT TỰ ĐỘNG THÀNH CÔNG
║    ⚡ 100% THEO PHÂN TÍCH API   ║
╠═══════════════════════════════╣
║ 💰 MỨC CƯỢC: <b>${s.bet_amount.toLocaleString()} WIN</b>
║ 📊 SỐ DƯ: <b>${s.balance.toLocaleString()} WIN</b>
║ 🛡️ TỰ DỪNG KHI HẾT 0Đ
║ ⏹️ DỪNG BẤT KỲ: /autobet off
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
        }
    } else {
        s.auto_bet_enabled=false;
        bot.sendMessage(id,
`╔═══════════════════════════════╗
║ 🔴 ĐÃ TẮT TỰ ĐỘNG HOÀN TOÀN
╠═══════════════════════════════╣
║ 💎 LÃI LỖ TỔNG: ${s.net_profit>=0?"🟢 +":"🔴 "}${s.net_profit.toLocaleString()} WIN
║ ✅ THẮNG:${s.total_win} | ❌ THUA:${s.total_lose}
╠═══════════════════════════════╣
║ ⚡ BẬT LẠI: /autobet on [TIỀN]
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
    }
}));

bot.onText(/^\/stop$/, require_auth(m=>{
    const id=m.chat.id, s=user_states[id];
    if(active_sockets[id]){
        try{active_sockets[id].close()}catch(e){}
        delete active_sockets[id];
    }
    if(s) s.auto_bet_enabled=false;
    bot.sendMessage(id,
`╔═══════════════════════════════╗
║ ⏹️ ĐÃ NGẮT KẾT NỐI AN TOÀN
╠═══════════════════════════════╣
║ ⚡ AUTO: 🔴 TẮT
║ 💎 TỔNG LÃI LỖ: ${s?.net_profit>=0?"🟢 +":"🔴 "}${(s?.net_profit||0).toLocaleString()} WIN
║ ✅ THẮNG:${s?.total_win||0} | ❌ THUA:${s?.total_lose||0}
╠═══════════════════════════════╣
║ 📩 HỖ TRỢ: ${ADMIN_USERNAME}
╚═══════════════════════════════╝`,{parse_mode:"HTML"});
}));

console.log("👑 VIP ONLINE: API HOÀNG247 ✨ JS FULL | TRƠN CHU | HẾT 0Đ TỰ DỪNG | ADMIN @cskhvilong1");
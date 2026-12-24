// Synthetic records for the standalone preview. All amounts returned by this fixture are in cents.
function demoData() {
  const ledger = [], imports = [], batches = [], notes = {};
  const personal = '个人日常支出', family = '家庭共同开支', work = '公司代报销', fun = 'fucking money';
  const manual = '手动记账', ali = '支付宝导入', wx = '微信导入';
  const bank = ['招商银行（6608）', manual], savings = ['建设银行（2916）', manual];
  const wechat = ['微信零钱', wx], alipay = ['支付宝余额', ali], card = [bank[0], ali];
  const pad = n => String(n).padStart(2, '0');
  const date = (m,d) => '2026-' + pad(m) + '-' + pad(d);
  let seed = 1209;
  const rand = n => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % n;
  const at = h => pad(h) + ':' + pad(rand(60));
  const pick = list => list[rand(list.length)];
  function record(m, d, time, kind, yuan, route, category, sub, party, memo, purpose='', project='', original='', toAccount='') {
    const amount = Math.round(yuan * 100), [account, source] = route;
    const entry = {
      id: 'L26-' + String(ledger.length + 1).padStart(4, '0'), date: date(m,d), time, kind, amount,
      net: kind === '收入' || kind === '支出' ? amount : 0,
      outstanding: purpose === work ? amount : 0,
      category, sub, purpose, account, toAccount, party, memo, project, source, original
    };
    ledger.push(entry);
    return entry;
  }
  function credit(original, m, d, kind, yuan) {
    const refund = kind === '退款';
    const entry = record(m, d, at(15), kind, yuan, refund ? [original.account,original.source] : bank,
      original.category, original.sub, refund ? original.party : '远帆设计工作室',
      original.memo + (refund ? '退差价' : '报销到账'), '', original.project, original.id);
    if (refund) original.net -= entry.amount;
    if (original.purpose === work) original.outstanding -= entry.amount;
  }
  const highlights = [
    [1698, family, '日用购物', '家电', '苏宁易购', '扫地机器人'],
    [168, family, '吃', '年货', '杏花楼', '春节糕点'],
    [3690, fun, '出行', '旅行住宿', '携程旅行', '大理春游四晚住宿'],
    [1060, personal, '医疗健康', '口腔护理', '知禾口腔', '补牙和洁牙'],
    [2040, fun, '娱乐文化', '现场演出', '大麦', '音乐节双日票'],
    [289, family, '住', '维修', '邻里家修', '空调清洗'],
    [5499, personal, '日用购物', '数码', '京东自营', '笔记本电脑'],
    [1850, family, '住', '家具', '宜家家居', '餐桌和餐椅'],
    [398, personal, '日用购物', '服饰', '优衣库', '秋季外套'],
    [4240, family, '出行', '机票', '东方航空', '国庆家庭往返机票'],
    [1399, personal, '运动健身', '课程', '跃动羽毛球馆', '羽毛球训练课'],
    [508, family, '日用购物', '床上用品', '无印良品', '冬季被套']
  ];
  const lunch = ['老乡鸡','小杨生煎','和府捞面','桂源铺小食堂','陈香贵','南城香'];
  const market = ['盒马鲜生','山姆会员商店','永辉超市','叮咚买菜','朴朴超市'];
  const dinner = ['外婆家','江南小馆','海底捞','新白鹿餐厅','西贝莜面村'];
  const coffee = ['瑞幸咖啡','Manner Coffee','皮爷咖啡','星巴克'];
  const advances = {
    2: [320, '出行', '高铁', '铁路12306', '项目组往返车票', '春季调研'],
    5: [680, '住', '差旅住宿', '全季酒店', '布展住宿', '品牌展会'],
    8: [426, '日用购物', '办公用品', '晨光文具', '活动物料', '新品发布会'],
    11: [1260, '住', '差旅住宿', '亚朵酒店', '客户现场住宿', '苏州交付'],
    12: [386, '日用购物', '印刷', '青禾图文', '样册印刷', '冬季提案']
  };
  for (let m = 1; m <= 12; m++) {
    const monthEnd = m === 12 ? 17 : 26;
    const spend = (d, h, route, yuan, purpose, category, sub, party, memo, project) =>
      record(m, d, typeof h === 'string' ? h : at(h), '支出', yuan, route, category, sub, party, memo, purpose, project);
    spend(1, 9, bank, m <= 6 ? 2800 : 2950, family, '住', '房租', '青桐公寓', m + '月房租');
    spend(2, 8, wechat, 8 + rand(12), personal, '吃', '早餐', '桃李面包房', '面包和牛奶');
    spend(2 + rand(3), 19, card, 185.8 + rand(175), family, '吃', '生鲜', pick(market), '一周蔬菜和肉类');
    spend(3, 7, alipay, 100, personal, '出行', '公交地铁', '城市交通卡', '通勤月票');
    const salary = [10320,10650,10980,10420,11250,10840,11960,11400,11520,11680,12420,12180][m-1];
    record(m, m === 12 ? 21 : 5, '10:06', '收入', salary, bank, '工资薪金', '工资', '远帆设计工作室', m + '月工资');
    spend(6, 11, alipay, (m >= 6 && m <= 9 ? 220 : 86) + rand(112) + ((m*43)%99)/100, family, '住', '水电燃气', '国家电网', '住宅电费');
    spend(5 + rand(3), 18, wechat, 138 + rand(220), family, '吃', '家庭聚餐', pick(dinner), '周末家庭聚餐');
    spend(7, 20, card, 75.9 + rand(152), family, '日用购物', '家居清洁', '京东超市', '洗衣液和纸品');
    spend(8, 12, wechat, 22 + rand(24), personal, '吃', '午餐', pick(lunch), '工作午餐');
    spend(8 + rand(2), 20, wechat, 46 + rand(74), fun, '娱乐文化', '电影', '猫眼电影', '晚场电影');
    spend(9, 9, alipay, 15 + rand(15), personal, '吃', '咖啡', pick(coffee), '拿铁');
    spend(10, 10, bank, 79, personal, '通讯', '话费', '中国移动', '手机套餐');
    const special = spend(11, 16, card, ...highlights[m-1]);
    if (m === 1 || m === 7 || m === 9) credit(special, m, 14, '退款', m === 7 ? 200 : 60);
    spend(12, 19, wechat, 80 + rand(136), personal, '运动健身', '场地', '跃动羽毛球馆', '球场费');
    spend(13, 12, alipay, 18 + rand(25), personal, '吃', '午餐', pick(lunch), '午间简餐');
    spend(14, 21, wechat, 23.4 + rand(53), personal, '出行', '打车', '滴滴出行', '打车回家');
    if (advances[m]) {
      const advance = spend(15, 14, bank, advances[m][0], work, ...advances[m].slice(1));
      if (m < 12) credit(advance, m, 22, '报销回款', m === 11 ? 600 : advances[m][0]);
    }
    spend(16, 17, alipay, 145.6 + rand(168), family, '吃', '生鲜', pick(market), '水果和日用食材');
    spend(monthEnd - 1, 19, wechat, 35.8 + rand(66), fun, '娱乐文化', '图书', '西西弗书店', '新书');
    record(m, monthEnd, at(10), '转账', 2000 + 500 * rand(4), bank, '转账', '储蓄', '本人账户', '每月存款', '', '', '', savings[0]);
    if (m < 12) {
      spend(19, 12, wechat, 31 + rand(22), personal, '吃', '外卖', '美团外卖', '午餐便当');
      spend(23, 20, card, 128 + rand(236), family, '吃', '家庭聚餐', pick(dinner), '家人聚餐');
      spend(27, 9, alipay, 25, fun, '娱乐文化', '会员订阅', '腾讯视频', '月度会员');
    } else {
      spend(20, '08:45', wechat, 18, personal, '吃', '咖啡', '瑞幸咖啡', '生椰拿铁');
      spend(21, '21:10', alipay, 25, fun, '娱乐文化', '会员订阅', '腾讯视频', '月度会员');
      spend(22, '19:26', card, 168.6, family, '日用购物', '家居用品', '宜家家居', '厨房收纳盒');
      spend(23, '08:36', wechat, 26.8, personal, '出行', '打车', '滴滴出行', '上班通勤');
      spend(23, '12:18', alipay, 32, personal, '吃', '午餐', '和府捞面', '牛肉面套餐');
    }
  }
  ledger.sort((a,b) => (b.date+b.time).localeCompare(a.date+a.time));
  function batch(scope, id, source, time) {
    const ids = imports.filter(r => r.scope === scope && r.batch === id).map(r => r.id);
    batches.push({scope, id, source, date:date(12,23)+' '+time, total:ids.length, added:ids.length, ids});
  }
  function reviewGroup(group, topic, advice, rows, stage='初判', held=false) {
    for (const [party, product, yuan, hour, issue='', kind='支出'] of rows) {
      const i = imports.length, id = 1001+i, row = i+1, day = 22 - Math.floor(i*0.75);
      const entry = {
        id, scope:'test', batch:'ALI-0001', source:ali, row, date:day > 0 ? date(12,day) : date(11,day+30),
        time:at(hour)+':'+pad(rand(60)), kind, amount:Math.round(yuan*100), party, product,
        account:pick([card[0],alipay[0],savings[0]]), state:'交易成功', status:'待审核',
        issues:issue ? [issue] : [], links:[], suggestion:advice, posted:[]
      };
      imports.push(entry);
      notes[id] = {batch:entry.batch, row, date:entry.date, amount:entry.amount, stage, group,
        topic, summary:party+' · '+product, advice, held, edit:null};
    }
  }
  reviewGroup('11', '工作日用餐', '请确认是自己用餐、家庭用餐，还是替公司垫付。', [
    ['和合谷','鸡排饭套餐',28.9,12], ['永和大王','豆浆油条',12,8],
    ['西少爷','肉夹馍套餐',26.5,12], ['绿茶餐厅','多人套餐',238,19,'用餐人待确认']
  ]);
  reviewGroup('12', '打车与差旅', '请区分个人出行和公务差旅，公务垫款还需对应项目。', [
    ['高德打车','市内快车',35.6,18], ['曹操出行','商务区至高铁站',57.2,8,'差旅用途待核实'],
    ['铁路12306','上海至杭州车票',73,14], ['如家酒店','杭州住宿一晚',318,21,'可能涉及报销']
  ]);
  reviewGroup('13', '家庭采购', '请核实家庭共用的部分，混合订单按实际金额拆分。', [
    ['盒马鲜生','生鲜及洗护用品',215.8,19,'可能含多种用途'], ['天猫超市','厨房纸和清洁剂',72.6,11],
    ['宜家家居','浴室置物架',89,15], ['良品铺子','坚果礼盒',118,20,'自用或送礼待确认']
  ]);
  reviewGroup('14', '自动续费', '请区分工作软件、个人订阅和娱乐会员。', [
    ['优酷视频','月度会员',25,8], ['网易云音乐','黑胶会员',18,9],
    ['金山办公','文档会员',15,10,'工作用途待核实'], ['夸克网盘','云存储月费',19.9,9]
  ]);
  reviewGroup('15', '运动和休闲', '请确认哪些属于日常锻炼，哪些计入娱乐。', [
    ['超级猩猩','团体训练课',99,18], ['星河体育馆','羽毛球场租金',120,19],
    ['猫眼电影','双人电影票',86,20], ['乐刻运动','月卡',169,17]
  ]);
  reviewGroup('16', '办公采购', '请核对垫付项目、可报销金额和是否已回款。', [
    ['得力办公','文件夹与签字笔',38.6,10], ['顺丰速运','寄送样品',26,14],
    ['印客邦','彩页装订',176,11,'报销项目待确认'], ['京东企业购','会议室转接线',79,15,'报销项目待确认']
  ]);
  reviewGroup('01', '个人通勤', '已确认为个人日常支出的通勤费用。', [
    ['上海地铁','地铁乘车码',5,8], ['哈啰单车','骑行月卡',16.8,9],
    ['滴滴出行','下班打车',29.4,21], ['申城出行','市内出租车',42,18],
    ['久事公交','公交乘车码',2,7]
  ], '已答');
  reviewGroup('02', '家庭水电网', '已确认为家庭共同开支，归入居住费用。', [
    ['上海城投水务','住宅水费',56.4,10], ['上海燃气','燃气费',83.7,10],
    ['中国电信','家庭宽带',99,9], ['青荷物业','物业管理费',295,13]
  ], '已答');
  reviewGroup('03', '个人早餐', '已确认为个人日常支出的早餐。', [
    ['巴比馒头','菜包和豆浆',9.5,8], ['全家便利店','饭团和牛奶',15.8,8],
    ['早安山丘','三明治套餐',23,9], ['泸溪河','桃酥和蛋糕',22,8]
  ], '已答');
  reviewGroup('04', '娱乐消费', '已确认为娱乐开支，归入娱乐文化。', [
    ['上海大剧院','音乐会门票',380,14], ['米未剧场','周末演出',166,20],
    ['磨铁书店','推理小说',48,19], ['哔哩哔哩','大会员季卡',68,11]
  ], '已答');
  reviewGroup('05', '家庭生鲜', '已确认为家庭共同开支中的日常食材。', [
    ['美团买菜','蔬菜和鸡蛋',65.9,17], ['钱大妈','猪肉与鲜鱼',89.2,18],
    ['百果园','水果',53.6,20], ['光明随心订','鲜奶订购',129,7],
    ['麦德龙','米面粮油',245.8,12]
  ], '已答');
  reviewGroup('', '暂缓核对', '先保留，核对交易详情和原始凭证后再处理。', [
    ['林舟','转账',520,18,'往来性质不明'], ['轻舟民宿','押金退回',300,16,'待关联原单','收入'],
    ['华联商厦','扫码付款',248,14,'缺少商品明细'], ['云游旅行','行程改签退款',86,13,'待确认原订单','收入']
  ], '初判', true);
  reviewGroup('', '个人日用', '草稿按个人日常支出整理，等集中确认。', [
    ['屈臣氏','洗面奶',72,19], ['名创优品','折叠雨伞',35,17], ['海王星辰','创可贴',12.8,9],
    ['迪卡侬','跑步袜',39.9,15], ['小米商城','充电线',29,20]
  ], '已有草稿');
  reviewGroup('', '餐饮草稿', '草稿按个人日常餐饮整理，等集中确认。', [
    ['麦当劳','午市套餐',25.5,12], ['太二酸菜鱼','单人餐',49,18], ['库迪咖啡','美式咖啡',9.9,8],
    ['吉野家','牛肉饭',32,13], ['罗森便利店','酸奶和饭团',16.5,8]
  ], '已有草稿');
  batch('test', 'ALI-0001', ali, '14:30');
  ledger.filter(e => e.source === wx && e.date.startsWith('2026-12')).forEach((e,i) => {
    imports.push({
      id:2001+i, scope:'live', batch:'WX-0001', source:wx, row:i+1, date:e.date, time:e.time+':00',
      kind:e.kind, amount:e.amount, party:e.party, product:e.memo, account:e.account, state:'交易成功',
      status:'已入账', issues:[], links:[], suggestion:'', posted:[e.id]
    });
  });
  batch('live', 'WX-0001', wx, '13:15');
  return {ledger, imports, batches, demo:true, accountPrefs:[bank,savings].map(([name])=>({name,group:'个人资产',alias:''})), accountBases:[
    {name:bank[0],date:'2025-12-31',amount:4500000},
    {name:savings[0],date:'2025-12-31',amount:1540000},
    {name:'示例信用卡',date:'2026-10-31',amount:-40000}
  ], review:{version:'demo',notes,warning:''}, warnings:[]};
}

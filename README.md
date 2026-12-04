# ⚡ Hiroisho Pro — Electrical PDF Takeoff & Hiroisho System
**ระบบถอดแบบและนับจำนวนอุปกรณ์ไฟฟ้าบนไฟล์ PDF (Client-Side Single-File WebApp)**

[![Static WebApp](https://img.shields.io/badge/Architecture-Single--File%20HTML-amber?style=for-the-badge)](./index.html)
[![Firebase](https://img.shields.io/badge/Backend-Firebase%20Auth%20%26%20Firestore-orange?style=for-the-badge)](https://firebase.google.com/)
[![GitHub Pages](https://img.shields.io/badge/Deploy-GitHub%20Pages-blue?style=for-the-badge)](https://pages.github.com/)

**Hiroisho Pro** คือเว็บแอปพลิเคชันสำหรับงานประมาณราคาและถอดแบบระบบไฟฟ้า (電気設備拾い出し) บนไฟล์แบบแปลน PDF พัฒนาในรูปแบบ **100% Client-Side Single-File Static WebApp (`index.html`)** พร้อมระบบซิงค์ฐานข้อมูลกลางและการทำงานร่วมกันแบบเรียลไทม์ผ่าน Firebase

---

## ✨ ฟีเจอร์หลัก (Key Features)

### 1. พื้นที่แสดงแบบแปลน PDF 80%+ & รองรับ Stylus เต็มรูปแบบ
- **Canvas Workspace กว้างขวาง:** จัดสัดส่วนพื้นที่แสดงแบบแปลน PDF อย่างน้อย **80% ของหน้าจอ** พร้อมแถบเครื่องมือซ้าย-ขวาที่พับเก็บ/ซ่อนได้ (Collapsible Drawers)
- **Responsive & Stylus Support:** ใช้งานได้ลื่นไหลทั้งบน PC, iPad, Samsung Galaxy Tab, Huawei MatePad และสมาร์ทโฟน
  - รองรับปากกา **Apple Pencil, S Pen, M-Pencil** พร้อมโหมด **กันฝ่ามือ (Palm Rejection)**
  - รองรับ **Pinch-to-Zoom** (จีบ 2 นิ้วซูม), **2-Finger Pan** (ลาก 2 นิ้วเลื่อน) และ **แถบปุ่มลัดบนจอสัมผัส** ขณะเดินสาย (`↩ ถอย 1 จุด`, `✔ จบเส้น`, `✔ จบเส้น + แนวดิ่ง`) รวมถึงแตะ 2 ครั้งที่จุดปลายเพื่อจบเส้น

### 2. การจัดการโครงการหลายระบบ (Multi-System) & แบบแก้ไข (Revision)
- **Multi-System Project:** กำหนดชื่อโครงการและพิมพ์เพิ่มชื่อระบบงานได้เองโดยตรง (เช่น `強電`, `弱電`, `火災報知`, `ระบบแสงสว่าง`) และสลับระบบงานที่กำลังทำได้ตลอดเวลา
- **Multi-PDF & Revision Update:** เปิดไฟล์ PDF พร้อมกันหลายไฟล์ (Multi-select / Drag & Drop) และมีปุ่ม **อัปเดตแบบแก้ไข (Revision)** เพื่อแทนที่ไฟล์ PDF ฉบับใหม่ (`[Rev.2]`, `[Rev.3]`) โดยคงรายการนับอุปกรณ์ การเดินสาย ป้าย Tag และค่าสเกลเดิมไว้ครบถ้วน
- **Per-Page Scale Memory:** บันทึกมาตราส่วนแยกอิสระรายหน้า (เช่น หน้า 1 `1:50`, หน้า 2 `1:200`) พร้อมเครื่องมือ **วัดระยะ 2 จุด (2-Point Calibration)**
- **Save & Auto-Save:** บันทึกโปรเจกต์ลงเครื่องอัตโนมัติและส่งออกเป็นไฟล์ `.hiroisho.json` รองรับ File System Access API Auto-Save

### 3. ฐานข้อมูลกลาง (Shared Cloud Database) & พื้นที่หน้างาน
- **Global Cloud Sync & Deduplication:** ตรวจสอบข้อมูลซ้ำอัตโนมัติทั้งในฐานข้อมูลอุปกรณ์นับ สายไฟ และท่อร้อยสาย พร้อมซิงค์ขึ้น **Firebase Cloud Firestore** ทันทีเพื่อให้ทีมงานทุกคนใช้งานร่วมกันได้
- **Count Catalog (5 หัวข้อมาตรฐาน):** บันทึกเฉพาะ `หมวดอุปกรณ์ (工種/区分)`, `ชื่ออุปกรณ์ (名称)`, `สเปค 1 (仕様1)`, `สเปค 2 (仕様2)` และ `สเปค 3 (仕様3)` (ไม่มีช่องหน่วย) แปลงข้อความเป็น **半角カタカナ (Half-width Katakana)** อัตโนมัติ และรองรับ Import/Export `.csv`
- **พื้นที่หน้างานอิสระ:** เริ่มต้นเป็นค่าว่างให้ผู้ใช้งานตั้งค่า `อาคาร/โซน (棟)`, `ชั้น (階)` และ `แบ่งพื้นที่ (区分け)` เองทั้งหมด

### 4. CAD Line Types, สีโปร่งแสง, สีที่ชอบ & Tag Drag Lock
- **Translucent Colors & Favorite Palette:** จุดนับและเส้นสายไฟแสดงผลแบบโปร่งแสง (`alpha ~ 0.50`) เพื่อให้มองทะลุเห็นสัญลักษณ์บนแบบแปลน PDF ด้านล่างชัดเจน พร้อมปุ่ม **`+ เพิ่มสีที่ชอบ`**
- **วิธีติดตั้งสายไฟ/ท่อ & CAD Line Types อัตโนมัติ:**
  - เลือกวิธีติดตั้งสายไฟ (`ｺ`, `ﾄﾞ`, `ｶ`, `PF`, `ﾗ`, `ｻ`) และวิธีติดตั้งท่อ (`ｲ`, `ﾛ`, `ﾛﾄ`, `ﾄﾞ`) พร้อมตั้งค่าจำนวนท่อเริ่มต้นอัตโนมัติ (`0` สำหรับ `ｺ/ﾗ/ｻ` และ `1` สำหรับ `ﾄﾞ/ｶ/PF`)
  - ปรับรูปแบบเส้นประ CAD อัตโนมัติตามวิธีเดินสาย (`dashdot`, `dashed.5x`, `PHANTOMx2`, `continuous`) และแสดงจุดแนวดิ่ง (`↑ 立上` / `↓ 立下`) เป็นวงกลมโปร่ง
- **Smart Tag & Drag Lock:**
  - จุดนับจำนวน `1` แสดงเฉพาะจุดวงกลม และแสดงป้าย `x2`, `x3` เมื่อนับเพิ่มตั้งแต่ 2 ตัวขึ้นไป
  - **ล็อกการลากป้าย Tag เฉพาะโหมด `🖐 เลือก/เลื่อน`** เพื่อป้องกันการลากโดนโดยไม่ตั้งใจขณะนับหรือเดินสาย

### 5. ทำงานร่วมกันแบบเรียลไทม์ (Firebase Realtime Collaboration)
- ซิงค์ไฟล์ PDF และรายการถอดแบบระหว่าง Host และผู้ร่วมงานแบบเรียลไทม์ แสดงรายชื่อสมาชิกที่ออนไลน์อยู่
- **Role-Based Permissions:** ผู้ร่วมงานแก้ไข/ย้าย Tag/ลบได้เฉพาะรายการของตนเอง ส่วน Host จัดการได้ทั้งหมด รวมถึงควบคุมการปิดห้องแชร์หรือนำสมาชิกออกจากห้องได้ทันที

### 6. ตาราง 拾い書, Export Excel แยกระบบ และ Non-Flatten Interactive PDF
- **Expression Breakdown Format:** แสดงสมการการบวกต่อกันทีละรายการ (เช่น `3.0+3.0`, `1+2+1`) ทั้งในตาราง `📋 拾い書` และไฟล์ Excel เพื่อตรวจสอบที่มาของแต่ละจุด/แต่ละเส้นได้ครบถ้วน
- **Export Excel (`.xlsx`):** แยกชีตมาตรฐานญี่ปุ่น **`個数もの(集計)`** และ **`ｹｰﾌﾞﾙ(拾い)`** (แยก `実測長(m)` แนวราบ, `立上り(m)` แนวดิ่ง และ `立上り箇所(箇所)` จำนวนจุดแนวดิ่ง)
- **Export Non-Flatten PDF:** สร้าง Interactive PDF Annotations จริง (`PolyLine`, `Circle`, `FreeText`) เปิดขยับ แก้ไข หรือซ่อน/ลบเส้นและป้าย Tag ใน **Adobe Acrobat / Bluebeam** ได้ทันที

---

## 🚀 วิธีการติดตั้งและ Deploy บน GitHub Pages + Firebase

### ขั้นตอนที่ 1: เตรียม Repository บน GitHub
1. สร้าง Repository ใหม่บน GitHub (เช่น `hiroisho-pdf-takeoff`)
2. อัปโหลดไฟล์ `index.html` และ `README.md` ขึ้นไปยัง Branch `main`
3. ไปที่เมนู **Settings > Pages** ของ Repository
4. ในหัวข้อ **Build and deployment** เลือก Source เป็น **Deploy from a branch** และเลือก Branch **`main`** โฟลเดอร์ **`/ (root)`** แล้วกด **Save**

### ขั้นตอนที่ 2: ตั้งค่า Firebase (Authentication & Cloud Firestore)
1. ไปที่ [Firebase Console](https://console.firebase.google.com/) และสร้างโปรเจกต์ใหม่
2. เปิดใช้งาน **Authentication**:
   - ไปที่ **Build > Authentication > Sign-in method**
   - เปิดใช้งาน **Anonymous** (สำหรับการเข้าใช้งานทันทีและสร้างห้องแชร์งาน)
3. เปิดใช้งาน **Cloud Firestore**:
   - ไปที่ **Build > Firestore Database** และกด **Create database**
   - ตั้งค่า **Firestore Security Rules** เพื่ออนุญาตการซิงค์ฐานข้อมูลกลางและห้องทำงานร่วมกัน:
     ```javascript
     rules_version = '2';
     service cloud.firestore {
       match /databases/{database}/documents {
         match /artifacts/{appId}/public/data/{document=**} {
           allow read, write: if request.auth != null;
         }
       }
     }
     ```
4. ไปที่ **Project Settings > General > Your apps** เลือกไอคอน Web (`</>`) เพื่อคัดลอกค่า `firebaseConfig`
5. เปิดเว็บแอปพลิเคชัน กดปุ่ม **แชร์งาน** > เปิดหัวข้อ **ตั้งค่า / ทดสอบการเชื่อมต่อ Firebase Config** วาง JSON Config ของคุณแล้วกด **บันทึกและทดสอบการเชื่อมต่อ**

---

## 🛠️ เทคโนโลยีที่ใช้ (Tech Stack)
- **Core:** HTML5, Vanilla JavaScript (ES Modules), Tailwind CSS
- **PDF Engine:** [PDF.js](https://mozilla.github.io/pdf.js/) (Rendering) & [pdf-lib](https://pdf-lib.js.org/) (Non-Flatten Interactive Annotations)
- **Excel Export:** [SheetJS (xlsx)](https://sheetjs.com/)
- **Cloud & Realtime Sync:** Firebase Authentication & Cloud Firestore (v10 Modular SDK)
- **Icons:** [Lucide Icons](https://lucide.dev/)

---

## 📄 License
MIT License — สามารถนำไปใช้งานและพัฒนาต่อยอดสำหรับงานวิศวกรรมระบบไฟฟ้าได้อย่างอิสระ
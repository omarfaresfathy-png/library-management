# Library Management API

REST API لنظام إدارة مكتبة: كتب، استعارة، إرجاع، وصلاحيات.
مبني بـ **Node.js + Express**، مع مصادقة **JWT** وتخزين على ملف JSON.

## المميزات

- **مصادقة JWT** مع تشفير كلمات السر بـ `bcrypt`.
- **صلاحيات**: المستخدم العادي يستعير ويرجّع، والـ admin بس هو اللي يضيف ويعدّل ويمسح الكتب.
- **كتابة آمنة**: بيتم الكتابة في ملف مؤقت وبعدين `rename`، فمفيش ملف بيتبوّظ في النص.
- **queue للعمليات**: كل read-modify-write بيمر في طابور، فطلبين في نفس اللحظة مش بيضيّعوا تغييرات بعض.
- **rate limiting** على تسجيل الدخول (10 محاولات كل 15 دقيقة لكل IP).
- **التحقق من المستخدم في كل طلب** من قاعدة البيانات، فلو اتشال أو اتغيّرت صلاحيته بيأثر فورًا مش بعد ما التوكن يخلص.
- **pagination** وفلترة وبحث على الكتب.
- منع حذف كتاب عليه استعارة شغالة، ومنع تقليل عدد النسخ تحت عدد المستعار.

## التشغيل

```bash
npm install
export JWT_SECRET="put-a-long-random-string-here-at-least-16-chars"
npm start
```

على Windows (PowerShell):

```powershell
$env:JWT_SECRET="put-a-long-random-string-here-at-least-16-chars"
npm start
```

السيرفر بيشتغل على <http://localhost:4000>

أول مرة بيشتغل، بيعمل admin تلقائيًا ويطبع الباسورد في الـ console مرة واحدة. احفظه.

## متغيرات البيئة

| المتغير | مطلوب | الوظيفة |
|---|---|---|
| `JWT_SECRET` | أيوه (16 حرف على الأقل) | مفتاح توقيع التوكنات |
| `ADMIN_EMAIL` | لا | إيميل الأدمن، الافتراضي `admin@example.com` |
| `ADMIN_PASSWORD` | لا | باسورد الأدمن، لو مش موجود بيتولّد ويتطبع مرة واحدة |
| `PORT` | لا | الافتراضي `4000` |

## الـ API

| الطريقة | المسار | الصلاحية | الوظيفة |
|---|---|---|---|
| `POST` | `/auth/register` | عام | تسجيل مستخدم |
| `POST` | `/auth/login` | عام | تسجيل دخول |
| `GET` | `/books` | عام | قائمة الكتب (بحث وفلترة وصفحات) |
| `GET` | `/books/:id` | عام | كتاب واحد |
| `POST` | `/books` | admin | إضافة كتاب |
| `PUT` | `/books/:id` | admin | تعديل كتاب |
| `DELETE` | `/books/:id` | admin | حذف كتاب |
| `POST` | `/borrow` | مستخدم | استعارة كتاب |
| `POST` | `/return` | مستخدم | إرجاع كتاب |
| `GET` | `/borrows` | مستخدم | استعاراتي (الأدمن يشوف الكل) |
| `GET` | `/health` | عام | حالة السيرفر |

### مثال

```bash
# تسجيل
curl -X POST http://localhost:4000/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Omar","email":"omar@example.com","password":"password123"}'

# إضافة كتاب (بعد الدخول كأدمن)
curl -X POST http://localhost:4000/books \
  -H "Authorization: Bearer <TOKEN>" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Clean Code","author":"Robert Martin","copiesTotal":3}'

# استعارة
curl -X POST http://localhost:4000/borrow \
  -H "Authorization: Bearer <TOKEN>" \
  -H 'Content-Type: application/json' \
  -d '{"bookId":"<BOOK_ID>","days":14}'
```

## البنية

```
library-management/
├── server.js       # كل الـ API
├── package.json
└── data.json       # بيتعمل تلقائيًا أول تشغيل
```

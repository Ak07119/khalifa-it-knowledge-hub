# Khalifa IT Knowledge Hub — استرجاع النظام من النسخة الاحتياطية

كل نسخة = ملف zip واحد على Google Drive في فولدر `Khalifa-Hub-Backups`.
- `...-with-files.zip` = **نسخة كاملة**: الداتابيز + الكود + **كل** الملفات المرفوعة (مرة في الأسبوع).
- `...-db-only.zip` = الداتابيز + الكود + **الملفات الجديدة أو اللي اتغيرت بس** من آخر نسخة كاملة.

لو سر `BACKUP_ZIP_PASSWORD` متضاف في GitHub فالملف مشفر بيه (افتحه بـ **7-Zip** أو **Keka**). لو مش متضاف فالملف مفتوح وحمايته من حساب Google Drive.

## جوه الـ zip
| المسار | فيه إيه |
|---|---|
| `MANIFEST.txt` | تاريخ النسخة، رقم الـ commit، **عدد الصفوف في كل جدول** (تقارن بيه بعد الاسترجاع) |
| `database/00-extensions.sql` | الـ extensions اللي المشروع بيستخدمها |
| `database/01-schema-public.sql` | هيكل الداتابيز: الجداول، الـ views، الدوال، الـ RLS policies، الـ triggers |
| `database/02-data-public-and-auth-users.sql` | كل البيانات + المستخدمين وباسوراداتهم (مشفرة) |
| `database/03-cron-jobs.sql` | الجدولة (فحص الإيميل، النسخ، التنبيهات) |
| `database/04-settings-reference.txt` | مرجع للقراءة: الـ buckets، سياسات التخزين، الـ extensions، أسماء أسرار الـ Vault |
| `database/05-privileges.sql` | مين يقدر يشغّل كل دالة ويقرا/يكتب كل جدول، بالظبط زي المشروع الحالي |
| `database/06-auth-triggers.sql` | الـ triggers على جدول المستخدمين (`auth.users`): عمل profile لليوزر الجديد، وإلغاء "لازم تغير الباسورد" بعد تغييره |
| `database/07-storage.sql` | الـ buckets وسياسات التخزين، جاهزين للتنفيذ |
| `database/08-migration-history.sql` | **للمرجع بس** — كل تعديل اتعمل على الداتابيز بالترتيب. **متنفذهوش** |
| `storage/` | الملفات المرفوعة (كلها في النسخة الكاملة، الجديدة بس في الـ db-only) + `ALL-FILES-LIST.tsv` قايمة بكل ملفات المشروع |
| `code/repo.bundle` | الكود كامل بتاريخ كل التعديلات (git) — فيه الموقع وكود الـ Edge Functions وسكريبتات النسخ والاسترجاع |
| `code/code-snapshot.zip` | آخر نسخة من الكود، من غير تاريخ |

## مش موجود في النسخة (عن قصد، لأسباب أمان) — لازم يكون محفوظ عندك في password manager
- أسرار الـ Edge Functions: `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `CRON_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
- سر الـ Vault `kh_cron_secret` (نفس قيمة `CRON_SECRET`).
- أسرار GitHub Actions (تحت).
- إعدادات Auth في لوحة Supabase (خطوة 7).
- جلسات الدخول المفتوحة وسجل دخول Supabase الداخلي: كل واحد هيسجل دخول تاني بس. (سجل النشاط بتاع الـ Hub نفسه موجود في البيانات.)

## الخطوات (من الصفر)
1. **افتح الـ zip** على كمبيوتر فيه `psql` (PostgreSQL 17 client) و Supabase CLI و Python 3. وفك `code/code-snapshot.zip` في فولدر `code/`.
2. **مشروع Supabase جديد** (نفس الـ region لو ينفع). خد من Dashboard > Connect: *Session pooler* connection string (فيه الباسورد اللي إنت حطيته) وسمّيه `NEW_DB_URL`. وخد الـ Project ref الجديد وسمّيه `NEW_REF`.
3. **غيّر رابط المشروع القديم** في ملفات الداتابيز (دالة الإشعارات وجدولة الإيميل بيستخدموه):
   ```
   sed -i "s/rbzfvvwuzvclkyprhwwi/$NEW_REF/g" database/01-schema-public.sql database/03-cron-jobs.sql
   ```
4. **استرجع الداتابيز بالترتيب ده بالظبط:**
   ```
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/00-extensions.sql
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/01-schema-public.sql
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/02-data-public-and-auth-users.sql
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/05-privileges.sql
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/06-auth-triggers.sql
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/07-storage.sql
   ```
   لو `00-extensions.sql` وقف عند extension معينة، فعّلها من Database > Extensions وشغّل الملف تاني. الملفات 05 و06 و07 ينفع تتشغل أكتر من مرة من غير مشاكل.
5. **الملفات المرفوعة:** اكتب الـ service role key بتاع المشروع الجديد بإيدك في الـ terminal (متحفظهوش في ملف):
   ```
   export SUPABASE_URL=https://$NEW_REF.supabase.co
   export SUPABASE_SERVICE_ROLE_KEY=...
   python3 code/tools/restore_storage.py <آخر نسخة with-files>/storage
   python3 code/tools/restore_storage.py <كل نسخة db-only أحدث منها>/storage     # من الأقدم للأحدث
   ```
   كده كل ملف بيرجع، حتى اللي اترفع بعد آخر نسخة كاملة. قارن بـ `storage/ALL-FILES-LIST.tsv` في أحدث نسخة.
6. **الـ Edge Functions:** من فولدر `code/`:
   ```
   supabase login
   supabase functions deploy admin-users  --project-ref $NEW_REF
   supabase functions deploy gmail-intake --project-ref $NEW_REF --no-verify-jwt
   supabase functions deploy shift-push   --project-ref $NEW_REF --no-verify-jwt
   supabase functions deploy archive-cleanup --project-ref $NEW_REF --no-verify-jwt
   ```
   وبعدين ادخل الأسرار بإيدك في Supabase > Edge Functions > Secrets: `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `CRON_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
   - لو مفاتيح الـ VAPID القديمة معاك: الإشعارات هترجع تشتغل على كل الأجهزة لوحدها.
   - لو ضاعت: اعمل مفاتيح جديدة من زرار **🔑 Push setup** في صفحة الشفتات، وكل واحد يدوس "تفعيل الإشعارات" تاني.
7. **الجدولة:** اعمل سر الـ Vault بنفس قيمة `CRON_SECRET`، وبعدين شغّل ملف الجدولة:
   ```
   psql "$NEW_DB_URL" -c "select vault.create_secret('<نفس قيمة CRON_SECRET>', 'kh_cron_secret');"
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/03-cron-jobs.sql
   ```
8. **إعدادات Auth** (Dashboard > Authentication): Site URL = رابط الـ Hub، أقل طول للباسورد 14، وقفل التسجيل العام (Sign-ups).
9. **ربط الموقع:** في الكود غيّر رابط المشروع القديم في كل الملفات، وحط مفتاح الـ anon الجديد في `config.js` (مفتاح الـ anon عام، مش سر):
   ```
   grep -rl rbzfvvwuzvclkyprhwwi --exclude-dir=.git . | xargs sed -i "s/rbzfvvwuzvclkyprhwwi/$NEW_REF/g"
   ```
   (بيغيّر `config.js`, `index.html`, `shifts.html`, `.github/workflows/backup.yml`, `tools/backup.sh`, `README.md`). اعمل commit وانتظر GitHub Pages.
10. **اتأكد:** قارن عدد الصفوف في `MANIFEST.txt` بالمشروع الجديد، وجرب: تسجيل دخول، فتح جهاز، صفحة الشفتات، "إرسال تجربة" للإشعارات، وزرار Run now في الـ Automation، وBackup now.

## لو GitHub نفسه راح
```
git clone code/repo.bundle khalifa-it-knowledge-hub
```
ارفعه على ريبو جديد وفعّل GitHub Pages (Settings > Pages > Deploy from branch `main`). وبعدين كمّل من خطوة 9، وفعّل الـ Actions والأسرار تاني عشان النسخ التلقائية ترجع.

## الأسرار اللازمة للنسخ التلقائي (GitHub > Settings > Secrets and variables > Actions)
`SUPABASE_DB_URL` (Session pooler)، `SUPABASE_SERVICE_ROLE_KEY`، `BACKUP_ZIP_PASSWORD` (اختياري)، `GDRIVE_CLIENT_ID`، `GDRIVE_CLIENT_SECRET`، `GDRIVE_REFRESH_TOKEN` (scope: `https://www.googleapis.com/auth/drive.file`).
**احتفظ بالأسرار دي كلها في password manager، لأنها مش جوه النسخة.** ولو استخدمت باسورد للـ zip، من غيره مش هتقدر تفتح النسخة.

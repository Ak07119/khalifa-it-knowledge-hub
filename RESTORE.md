# Khalifa IT Knowledge Hub — استرجاع النظام من النسخة الاحتياطية

النسخة الاحتياطية = ملف zip واحد على Google Drive في فولدر `Khalifa-Hub-Backups`، اسمه `Khalifa-Hub-Backup-YYYY-MM-DD_HHMM.zip`.
لو سر `BACKUP_ZIP_PASSWORD` متضاف في GitHub فالملف مشفر بيه (افتحه ببرنامج **7-Zip** أو **Keka**). لو مش متضاف فالملف مفتوح وحمايته من حساب Google Drive بس.

## جوه الـ zip
| المسار | فيه إيه |
|---|---|
| `MANIFEST.txt` | تاريخ النسخة، رقم الـ commit، **عدد الصفوف في كل جدول** (تقارن بيه بعد الاسترجاع) |
| `database/01-schema-public.sql` | هيكل الداتابيز: الجداول، الـ views، الدوال، الـ policies، الـ triggers |
| `database/02-data-public-and-auth-users.sql` | كل البيانات + المستخدمين وباسوراداتهم (مشفرة) |
| `database/03-cron-jobs.sql` | جدولة الفحص كل 5 دقائق |
| `database/04-settings-reference.txt` | الـ buckets وسياسات التخزين والـ extensions |
| `storage/` | الملفات المرفوعة (`pdq-archive`, `avatars`) |
| `code/repo.bundle` | الكود كامل بتاريخ كل التعديلات (git) |
| `code/code-snapshot.zip` | آخر نسخة من الكود، من غير تاريخ |

**مش موجود في النسخة (لأسباب أمان) وهتدخله بإيدك:** أسرار الـ Edge Functions (`GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `CRON_SECRET`)، وإعدادات Auth في لوحة Supabase.

## الخطوات (من الصفر)
1. **افتح الـ zip** على كمبيوتر فيه `psql` (PostgreSQL 17 client) و Supabase CLI.
2. **مشروع Supabase جديد** (نفس الـ region لو ينفع). خد من Dashboard > Connect: *Session pooler* connection string (فيه الباسورد اللي إنت حطيته) واسمه تحت `NEW_DB_URL`.
3. **فعّل الـ Extensions** من Database > Extensions: `pg_cron`, `pg_net`, `pgcrypto`, `supabase_vault` (و `uuid-ossp` بيكون شغال).
4. **استرجع الداتابيز بالترتيب:**
   ```
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/01-schema-public.sql
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f database/02-data-public-and-auth-users.sql
   ```
5. **الـ Storage:** من `04-settings-reference.txt` اعمل الـ buckets (`pdq-archive` خاص، `avatars` حسب اللي مكتوب)، واعمل سياسات التخزين زي ما هي مكتوبة، وبعدين ارفع محتوى فولدر `storage/<bucket>/` على نفس الـ bucket بنفس المسارات.
6. **الـ Edge Functions:** من فولدر `code/` (بعد فك `code-snapshot.zip`):
   ```
   supabase login
   supabase functions deploy gmail-intake --project-ref <NEW_REF> --no-verify-jwt
   supabase functions deploy admin-users  --project-ref <NEW_REF>
   ```
   وبعدين ادخل الأسرار بإيدك في Supabase > Edge Functions > Secrets: `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `CRON_SECRET` (قيمة عشوائية جديدة).
7. **جدولة الفحص:** اعمل السر في الـ Vault بنفس قيمة `CRON_SECRET`:
   ```
   select vault.create_secret('<نفس قيمة CRON_SECRET>', 'kh_cron_secret');
   ```
   وبعدين عدّل الرابط داخل `database/03-cron-jobs.sql` للمشروع الجديد ونفّذه.
8. **إعدادات Auth** (Dashboard > Authentication): Site URL = رابط الـ Hub، أقل طول للباسورد 14، وقفل التسجيل العام (Sign-ups).
9. **ربط الموقع:** في `config.js` غيّر `SUPABASE_URL` و `SUPABASE_ANON_KEY` للمشروع الجديد (مفتاح الـ anon عام، مش سر). اعمل commit وانتظر GitHub Pages.
10. **اتأكد:** قارن عدد الصفوف في `MANIFEST.txt` بالمشروع الجديد، وجرب تسجيل دخول وفتح جهاز وزرار Run now في الـ Automation.

## لو GitHub نفسه راح
```
git clone code/repo.bundle khalifa-it-knowledge-hub
```
ارفعه على ريبو جديد وفعّل GitHub Pages (Settings > Pages > Deploy from branch `main`). وبعدين كمّل من خطوة 9. وفعّل الـ Actions + الأسرار تاني لو عايز النسخ التلقائية ترجع.

## الأسرار اللازمة للنسخ التلقائي (GitHub > Settings > Secrets and variables > Actions)
`SUPABASE_DB_URL` (Session pooler)، `SUPABASE_SERVICE_ROLE_KEY`، `BACKUP_ZIP_PASSWORD` (اختياري)، `GDRIVE_CLIENT_ID`، `GDRIVE_CLIENT_SECRET`، `GDRIVE_REFRESH_TOKEN` (scope: `https://www.googleapis.com/auth/drive.file`).
**احتفظ بالباسورد وبالأسرار دي في password manager، لأنها مش جوه النسخة.** ولو استخدمت باسورد للـ zip، من غيره مش هتقدر تفتح النسخة.

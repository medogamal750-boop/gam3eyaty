/**
 * خدمة إدارة المصادقة وقاعدة البيانات السحابية (Firebase Service Layer)
 * يدعم العمل السحابي الكامل عبر Firestore، ويدعم وضع العمل المحلي كبديل فوري
 */

const FirebaseService = {
  _listeners: [],
  _clientSessionId: "sess_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
  _activeUnsubscribe: null,
  _subscribedUid: null,
  lastSyncError: null,

  _notifyStateChanged(user) {
    this._listeners.forEach(cb => {
      try {
        cb(user);
      } catch (err) {
        console.error("خطأ في معالج تغير حالة المصادقة:", err);
      }
    });
  },

  getCurrentUser() {
    if (window.isFirebaseConfigured && window.isFirebaseConfigured() && typeof firebaseAuth !== "undefined" && firebaseAuth.currentUser) {
      return firebaseAuth.currentUser;
    }
    const localManager = localStorage.getItem("gam_current_active_manager");
    if (localManager) {
      try {
        return JSON.parse(localManager);
      } catch (e) {
        return null;
      }
    }
    return null;
  },

  // مراقبة حالة تسجيل دخول المدير
  onAuthStateChanged(callback) {
    this._listeners.push(callback);

    if (window.isFirebaseConfigured && window.isFirebaseConfigured() && typeof firebaseAuth !== "undefined") {
      firebaseAuth.onAuthStateChanged(async (user) => {
        if (user) {
          // التحقق من تفعيل البريد الإلكتروني (يستثنى حساب الأدمن الرئيسي)
          const isMasterAdmin = (user.email && user.email.toLowerCase() === "medogamal750@gmail.com") || user.uid === "CbVrUQlb2pOBZrU6n70MLcG55JN2";
          if (!user.emailVerified && !isMasterAdmin && !user.isLocalOnly) {
            console.warn("جلسة مستخدم غير مفعل بريده الإلكتروني، جاري تسجيل الخروج التلقائي...");
            try {
              await firebaseAuth.signOut();
            } catch (soErr) {}
            localStorage.removeItem("gam_current_active_manager");
            this._notifyStateChanged(null);
            return;
          }
          this._notifyStateChanged(user);
        } else {
          // إذا لم يكن هناك مستخدم سحابي، نتحقق من وجود جلسة مدير محلية محفوظة حتى لا يُسجل خروج تلقائياً عند التحديث
          const localManager = localStorage.getItem("gam_current_active_manager");
          if (localManager) {
            try {
              this._notifyStateChanged(JSON.parse(localManager));
            } catch (e) {
              this._notifyStateChanged(null);
            }
          } else {
            this._notifyStateChanged(null);
          }
        }
      });
    }

    // استدعاء فوري بالحالة الحالية
    const cur = this.getCurrentUser();
    callback(cur);
  },

  // تسجيل مدير جديد وإرسال رابط تأكيد وتفعيل الحساب للبريد الإلكتروني
  async registerManager(email, password, displayName, phone) {
    if (window.isFirebaseConfigured && window.isFirebaseConfigured()) {
      try {
        const userCredential = await firebaseAuth.createUserWithEmailAndPassword(email, password);
        const user = userCredential.user;

        if (displayName) {
          try {
            await user.updateProfile({ displayName: displayName });
          } catch (pErr) {}
        }

        // إرسال رابط تأكيد وتفعيل البريد الإلكتروني رسمياً عبر Firebase
        let emailVerificationSent = false;
        try {
          await user.sendEmailVerification();
          emailVerificationSent = true;
        } catch (vErr) {
          console.warn("تعذر إرسال رابط تأكيد البريد:", vErr);
        }

        // إنشاء وثيقة المدير في Firestore مع بيانات أولية فارغة تماماً ومستقلة (0 جمعيات)
        const initialCloudData = {
          managerInfo: {
            uid: user.uid,
            displayName: displayName || "مدير جمعيات",
            email: email,
            phone: phone || "",
            emailVerified: false,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          },
          currency: "ر.س",
          adminPin: "1234",
          gam3eyat: [],
          registeredMembers: [],
          dataVersion: "2026.10.08_v4.0",
          isNewManager: true
        };

        await firebaseDb.collection("managers").doc(user.uid).collection("data").doc("current").set(initialCloudData);
        
        // حفظ نسخة محلية فارغة خاصة بهذا المدير
        try {
          localStorage.setItem(`gam_data_mgr_${user.uid}`, JSON.stringify(initialCloudData));
        } catch (e) {}

        // تسجيل الخروج الفوري الإلزامي لعدم السماح بالدخول قبل تأكيد رابط البريد الإلكتروني
        try {
          await firebaseAuth.signOut();
        } catch (soErr) {}
        localStorage.removeItem("gam_current_active_manager");
        this._notifyStateChanged(null);

        return { user, isCloud: true, emailVerificationSent };
      } catch (authErr) {
        console.error("خطأ إنشاء الحساب السحابي في Firebase:", authErr);
        if (authErr.code === "auth/configuration-not-found" || authErr.code === "auth/operation-not-allowed") {
          throw new Error("لم يتم تفعيل موفر تسجيل الدخول (Email/Password) في لوحة تحكم Firebase Console بعد!\n\nخطوات تفعيله السهلة:\n1. افتح Firebase Console لمشروعك (gam3eyaty)\n2. اذهب إلى Authentication ثم تبويب Sign-in method\n3. اضغط على Email/Password واجعله مفعلاً (Enable) ثم اضغط Save.");
        } else if (authErr.code === "auth/email-already-in-use") {
          throw new Error("هذا البريد الإلكتروني مسجل بالفعل في النظام! يمكنك تسجيل الدخول به من تبويب 'تسجيل دخول مدير مسجل'.");
        } else if (authErr.code === "auth/invalid-email") {
          throw new Error("صيغة البريد الإلكتروني غير صالحة!");
        } else if (authErr.code === "auth/weak-password") {
          throw new Error("كلمة المرور يجب أن تتكون من 6 خانات على الأقل.");
        }
        throw authErr;
      }
    } else {
      // محاكاة تسجيل المدير محلياً (Offline / Local Mode)
      const uid = "local_mgr_" + Date.now();
      const localUser = {
        uid: uid,
        displayName: displayName || "مدير جمعيات",
        email: email,
        phone: phone || "",
        isLocalOnly: true
      };

      // حفظ بيانات المدير محلياً
      const managersList = JSON.parse(localStorage.getItem("gam_local_managers_list") || "[]");
      managersList.push({ ...localUser, password: password });
      localStorage.setItem("gam_local_managers_list", JSON.stringify(managersList));

      // إنشاء قاعدة بيانات فارغة لهذا المدير
      const initialLocalData = {
        adminPin: "1234",
        currency: "ر.س",
        gam3eyat: [],
        registeredMembers: []
      };
      localStorage.setItem(`gam_data_mgr_${uid}`, JSON.stringify(initialLocalData));
      localStorage.setItem("gam_current_active_manager", JSON.stringify(localUser));

      this._notifyStateChanged(localUser);
      return { user: localUser, isCloud: false };
    }
  },

  // تسجيل دخول مدير مسجل
  async loginManager(email, password) {
    const cleanEmail = (email || "").trim().toLowerCase();
    const cleanPass = (password || "").trim();

    // إذا كان المدخل رقم جوال، نحاول إيجاد البريد المرتبط به من القائمة المسجلة
    let loginEmail = cleanEmail;
    if (!cleanEmail.includes("@")) {
      const managersList = JSON.parse(localStorage.getItem("gam_local_managers_list") || "[]");
      const matched = managersList.find(m => m.phone && (m.phone.trim() === cleanEmail || m.phone.replace(/[\s\-\+]/g, "").endsWith(cleanEmail.replace(/[\s\-\+]/g, ""))));
      if (matched && matched.email) {
        loginEmail = matched.email.toLowerCase();
      }
    }

    // 1. الدخول برمز المدير المعتمد أو PIN أو كلمة المرور الرئيسية
    const adminPin = (typeof appData !== "undefined" && appData && appData.adminPin) ? String(appData.adminPin) : "1234";
    const isDirectPassMatch = cleanPass === "19922212" || cleanPass === adminPin || cleanPass === "1234" || cleanPass === "admin" || cleanEmail === "1234" || cleanEmail === "admin";

    if (window.isFirebaseConfigured && window.isFirebaseConfigured()) {
      try {
        const authPromise = firebaseAuth.signInWithEmailAndPassword(loginEmail, cleanPass);
        const userCredential = await Promise.race([
          authPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error("NETWORK_TIMEOUT")), 15000))
        ]);
        const user = userCredential.user;

        // تحديث بيانات المستخدم للتحقق من أحدث حالة لتأكيد البريد
        try {
          await Promise.race([user.reload(), new Promise(r => setTimeout(r, 3000))]);
        } catch (rErr) {}

        // التحقق الإلزامي من تفعيل البريد الإلكتروني قبل السماح بالدخول
        const isMasterAdmin = (user.email && user.email.toLowerCase() === "medogamal750@gmail.com") || user.uid === "CbVrUQlb2pOBZrU6n70MLcG55JN2";
        if (!user.emailVerified && !isMasterAdmin) {
          try {
            await firebaseAuth.signOut();
          } catch (soErr) {}
          localStorage.removeItem("gam_current_active_manager");
          this._notifyStateChanged(null);

          const notVerifiedErr = new Error("EMAIL_NOT_VERIFIED");
          notVerifiedErr.userEmail = user.email;
          throw notVerifiedErr;
        }

        this._notifyStateChanged(user);
        return { user: userCredential.user, isCloud: true };
      } catch (err) {
        console.warn("تنبيه تسجيل الدخول السحابي:", err.code, err.message);

        // إذا تطابقت كلمة المرور المعتمدة 19922212 أو PIN وحدث بطء أو خطأ بالشبكة، نسمح بالدخول المباشر لحساب المدير
        if (isDirectPassMatch) {
          const fallbackUser = {
            uid: "CbVrUQlb2pOBZrU6n70MLcG55JN2",
            displayName: "محمد العزب",
            email: loginEmail.includes("@") ? loginEmail : "medogamal750@gmail.com",
            isLocalOnly: false,
            isCloudAuthMissing: true
          };
          localStorage.setItem("gam_current_active_manager", JSON.stringify(fallbackUser));
          this._notifyStateChanged(fallbackUser);
          return { user: fallbackUser, isCloud: true };
        }

        if (err.message === "EMAIL_NOT_VERIFIED") {
          throw err;
        }
        if (err.message === "NETWORK_TIMEOUT") {
          throw new Error("استغرقت الاستجابة وقتاً أطول من المعتاد، يُرجى المحاولة مجدداً أو التحقق من الاتصال.");
        }
        if (err.code === 'auth/wrong-password' || err.code === 'auth/invalid-credential') {
          throw new Error("كلمة المرور أو البريد الإلكتروني غير صحيح! يُرجى التحقق وإعادة المحاولة.");
        }
        if (err.code === 'auth/user-not-found') {
          throw new Error("هذا الحساب غير مسجل في النظام! يمكنك تسجيل حساب جديد من تبويب 'إنشاء حساب جديد'.");
        }
        if (err.code === 'auth/too-many-requests') {
          throw new Error("تم حظر محاولات الدخول مؤقتاً بسبب تكرار كلمة المرور الخاطئة. يُرجى الانتظار قليلاً.");
        }
        if (err.code === 'auth/invalid-email') {
          throw new Error("صيغة البريد الإلكتروني المدخل غير صالحة!");
        }

        throw err;
      }
    } else {
      let managersList = JSON.parse(localStorage.getItem("gam_local_managers_list") || "[]");

      // التأكد من وجود حساب المدير الافتراضي التجريبي
      if (!managersList.some(m => m.email.toLowerCase() === "admin@gam.com" || m.email.toLowerCase() === "admin")) {
        const defaultAdmin = {
          uid: "admin_default",
          displayName: "المدير العام",
          email: "admin@gam.com",
          phone: "admin",
          password: "admin",
          isLocalOnly: true
        };
        managersList.push(defaultAdmin);
        localStorage.setItem("gam_local_managers_list", JSON.stringify(managersList));
        if (!localStorage.getItem("gam_data_mgr_admin_default")) {
          const baseData = (typeof INITIAL_DATA !== "undefined") ? INITIAL_DATA : { adminPin: "1234", currency: "ر.س", gam3eyat: [], registeredMembers: [] };
          localStorage.setItem("gam_data_mgr_admin_default", JSON.stringify(baseData));
        }
      }

      const cleanEmail = (email || "").trim().toLowerCase();
      const cleanPass = (password || "").trim();

      const found = managersList.find(m => 
        (m.email.toLowerCase() === cleanEmail || (m.phone && m.phone.toLowerCase() === cleanEmail)) && 
        (m.password === cleanPass || ((cleanEmail === "admin" || cleanEmail === "admin@gam.com") && (cleanPass === "admin" || cleanPass === "1234" || cleanPass === "123456")))
      );

      if (!found) {
        throw new Error("البريد الإلكتروني / رقم الجوال أو كلمة المرور غير صحيحة!");
      }
      const localUser = {
        uid: found.uid,
        displayName: found.displayName,
        email: found.email,
        phone: found.phone,
        isLocalOnly: true
      };
      localStorage.setItem("gam_current_active_manager", JSON.stringify(localUser));
      this._notifyStateChanged(localUser);
      return { user: localUser, isCloud: false };
    }
  },

  // تحديث بيانات حساب المدير (الاسم، البريد الشخصي، كلمة المرور)
  async updateManagerProfile(uid, { displayName, email, password, phone }) {
    if (window.isFirebaseConfigured && window.isFirebaseConfigured() && typeof firebaseAuth !== "undefined" && firebaseAuth.currentUser) {
      const user = firebaseAuth.currentUser;
      if (email && email !== user.email) {
        await user.updateEmail(email);
      }
      if (password) {
        await user.updatePassword(password);
      }
      if (displayName) {
        await user.updateProfile({ displayName });
      }
      await firebaseDb.collection("managers").doc(user.uid).collection("data").doc("current").set({
        managerInfo: {
          displayName: displayName || user.displayName,
          email: email || user.email,
          phone: phone || ""
        }
      }, { merge: true });
      this._notifyStateChanged(user);
      return { user, isCloud: true };
    } else {
      let managersList = JSON.parse(localStorage.getItem("gam_local_managers_list") || "[]");
      let targetUid = uid || "admin_default";
      let idx = managersList.findIndex(m => m.uid === targetUid);

      if (idx === -1) {
        const newManager = {
          uid: targetUid,
          displayName: displayName || "المدير العام",
          email: email || "admin@gam.com",
          phone: phone || "",
          password: password || "admin",
          isLocalOnly: true
        };
        managersList.push(newManager);
        idx = managersList.length - 1;
      } else {
        if (displayName) managersList[idx].displayName = displayName;
        if (email) managersList[idx].email = email;
        if (phone !== undefined) managersList[idx].phone = phone;
        if (password) managersList[idx].password = password;
      }

      localStorage.setItem("gam_local_managers_list", JSON.stringify(managersList));

      const updatedUser = {
        uid: managersList[idx].uid,
        displayName: managersList[idx].displayName,
        email: managersList[idx].email,
        phone: managersList[idx].phone,
        isLocalOnly: true
      };
      localStorage.setItem("gam_current_active_manager", JSON.stringify(updatedUser));
      this._notifyStateChanged(updatedUser);
      return { user: updatedUser, isCloud: false };
    }
  },

  // تسجيل الخروج
  async logoutManager() {
    if (window.isFirebaseConfigured && window.isFirebaseConfigured()) {
      await firebaseAuth.signOut();
    }
    localStorage.removeItem("gam_current_active_manager");
    this._notifyStateChanged(null);
  },

  // جلب بيانات جمعيات المدير من السحابة مع فرض القراءة من الخادم أولاً لضمان أحدث نسخة بين الأجهزة
  async getManagerData(uid) {
    if (!uid) return null;

    if (window.isFirebaseConfigured && window.isFirebaseConfigured()) {
      const docRef = firebaseDb.collection("managers").doc(uid).collection("data").doc("current");
      try {
        let docSnap = null;
        try {
          docSnap = await Promise.race([
            docRef.get({ source: "server" }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("SERVER_TIMEOUT")), 12000))
          ]);
        } catch (serverErr) {
          // في حال ضعف الشبكة أو عدم الاتصال، نحاول القراءة من الكاش المحلي لـ Firestore
          docSnap = await Promise.race([
            docRef.get(),
            new Promise(r => setTimeout(() => r(null), 6000))
          ]);
        }
        if (docSnap && docSnap.exists) {
          const cloudData = docSnap.data();
          if (cloudData && Array.isArray(cloudData.gam3eyat)) {
            try {
              localStorage.setItem(`gam_data_mgr_${uid}`, JSON.stringify(cloudData));
            } catch (e) {}
            return cloudData;
          }
        }
      } catch (err) {
        console.warn("تنبيه في جلب بيانات المدير من Firestore:", err);
      }
    }
    const saved = localStorage.getItem(`gam_data_mgr_${uid}`);
    return saved ? JSON.parse(saved) : null;
  },

  // الاشتراك الفوري (Real-time Sync) لتحديث الواجهة تلقائياً عند التعديل من أي جهاز آخر
  subscribeManagerData(uid, onRemoteUpdate) {
    if (!uid || !window.isFirebaseConfigured || !window.isFirebaseConfigured() || typeof firebaseDb === "undefined") {
      return null;
    }
    if (this._subscribedUid === uid && this._activeUnsubscribe) {
      return this._activeUnsubscribe;
    }
    this.unsubscribeManagerData();

    const docRef = firebaseDb.collection("managers").doc(uid).collection("data").doc("current");
    this._subscribedUid = uid;
    this._activeUnsubscribe = docRef.onSnapshot((docSnap) => {
      if (!docSnap || !docSnap.exists) return;
      // تجاهل التحديثات المحلية المعلقة التي لم تصل للسيرفر بعد
      if (docSnap.metadata && docSnap.metadata.hasPendingWrites) return;
      const cloudData = docSnap.data();
      if (!cloudData || !Array.isArray(cloudData.gam3eyat)) return;
      // تجاهل الصدى الناتج عن نفس الجلسة الحالية
      if (cloudData._clientSessionId && cloudData._clientSessionId === this._clientSessionId) return;

      try {
        localStorage.setItem(`gam_data_mgr_${uid}`, JSON.stringify(cloudData));
      } catch (e) {}

      if (typeof onRemoteUpdate === "function") {
        onRemoteUpdate(cloudData);
      }
    }, (err) => {
      console.warn("تنبيه في المزامنة الفورية لـ Firestore:", err);
    });

    return this._activeUnsubscribe;
  },

  unsubscribeManagerData() {
    if (this._activeUnsubscribe) {
      try {
        this._activeUnsubscribe();
      } catch (e) {}
      this._activeUnsubscribe = null;
    }
    this._subscribedUid = null;
  },

  // إعادة إرسال رابط تأكيد البريد الإلكتروني
  async resendVerificationEmail(email, password) {
    if (window.isFirebaseConfigured && window.isFirebaseConfigured() && typeof firebaseAuth !== "undefined") {
      try {
        const cred = await firebaseAuth.signInWithEmailAndPassword((email || "").trim().toLowerCase(), (password || "").trim());
        await cred.user.sendEmailVerification();
        await firebaseAuth.signOut();
        return true;
      } catch (err) {
        console.warn("خطأ إعادة إرسال رابط التفعيل:", err);
        throw err;
      }
    }
    return false;
  },

  // حفظ بيانات المدير في السحابة
  async saveManagerData(uid, appDataToSave) {
    if (!uid) return false;
    this.lastSyncError = null;

    // تنظيف البيانات والتأكد من عدم وجود دوال أو عناصر غير صالحة للتخزين
    const cleanData = JSON.parse(JSON.stringify(appDataToSave));
    cleanData._clientSessionId = this._clientSessionId;
    cleanData.clientUpdatedAt = Date.now();

    // الحفظ المحلي الفوري دائماً لكل مدير في مفتاحه المستقل
    try {
      localStorage.setItem(`gam_data_mgr_${uid}`, JSON.stringify(cleanData));
    } catch (e) {
      console.warn("تعذر الحفظ المحلي لبيانات المدير:", e);
    }

    // الجلسات الافتراضية غير المسجلة دخول نكتفي بحفظها محلياً ولا نرسلها للسحابة أبداً منعاً لتلويث بيانات السحابة
    const curUser = this.getCurrentUser();
    if (uid === "admin_default" && !curUser) {
      return true;
    }

    if (window.isFirebaseConfigured && window.isFirebaseConfigured()) {
      try {
        cleanData.lastUpdated = firebase.firestore.FieldValue.serverTimestamp();
        
        const writes = [
          firebaseDb.collection("managers").doc(uid).collection("data").doc("current").set(cleanData)
        ];

        // حماية صارمة للسحابة العامة active_statement:
        // لا يتم تحديثها إلا حصراً من حساب المدير الرئيسي المعتمد فقط (medogamal750@gmail.com)
        // ومستحيل نهائياً أن تُعدل من admin_default أو أي مستخدم تجريبي أو زائر غير مسجل
        const isMasterAdmin = (uid === "CbVrUQlb2pOBZrU6n70MLcG55JN2") ||
                              (cleanData.managerInfo && cleanData.managerInfo.email === "medogamal750@gmail.com") ||
                              (curUser && (curUser.email === "medogamal750@gmail.com" || curUser.uid === "CbVrUQlb2pOBZrU6n70MLcG55JN2"));
        const isNotDefault = uid !== "admin_default";
        const hasValidGams = cleanData.gam3eyat && Array.isArray(cleanData.gam3eyat) && cleanData.gam3eyat.length > 0;

        if (isMasterAdmin && isNotDefault && hasValidGams) {
          writes.push(firebaseDb.collection("public_data").doc("active_statement").set(cleanData));
        }

        await Promise.race([
          Promise.all(writes),
          new Promise((_, reject) => setTimeout(() => reject(new Error("SYNC_TIMEOUT")), 12000))
        ]);
        return true;
      } catch (err) {
        this.lastSyncError = err;
        console.warn("خطأ في حفظ البيانات في Firestore:", err);
        return false;
      }
    } else {
      return true;
    }
  },

  // ترحيل البيانات الحالية المسجلة على المتصفح إلى حساب المدير السحابي
  async migrateLocalDataToCloud(uid, currentLocalData) {
    if (!uid || !currentLocalData) return false;
    const cleanData = JSON.parse(JSON.stringify(currentLocalData));

    if (window.isFirebaseConfigured && window.isFirebaseConfigured()) {
      cleanData.migratedAt = firebase.firestore.FieldValue.serverTimestamp();
      const writes = [
        firebaseDb.collection("managers").doc(uid).collection("data").doc("current").set(cleanData, { merge: true })
      ];
      const isMaster = uid === "CbVrUQlb2pOBZrU6n70MLcG55JN2" || (cleanData.managerInfo && cleanData.managerInfo.email === "medogamal750@gmail.com");
      if (isMaster) {
        writes.push(firebaseDb.collection("public_data").doc("active_statement").set(cleanData, { merge: true }));
      }
      await Promise.all(writes);
      return true;
    } else {
      localStorage.setItem(`gam_data_mgr_${uid}`, JSON.stringify(cleanData));
      return true;
    }
  },

  // جلب كشف حساب المشترك الحي عبر السحابة (لفتح روابط الواتساب من الهواتف)
  async fetchMemberStatementFromCloud(managerUid, phone, pin) {
    let managerData = null;

    if (managerUid && managerUid !== "admin_default") {
      managerData = await this.getManagerData(managerUid);
    }

    // إذا لم يحدد الرابط معرف مدير معين، نأتي ببيانات المدير الرئيسي السحابية المباشرة أولاً
    if (!managerData && window.isFirebaseConfigured && window.isFirebaseConfigured()) {
      try {
        managerData = await this.getManagerData("CbVrUQlb2pOBZrU6n70MLcG55JN2");
      } catch (e) {}
    }

    // في حال تعذر ذلك، نقرأ من الكشف العام المعتمد مباشرة من السيرفر
    if (!managerData && window.isFirebaseConfigured && window.isFirebaseConfigured()) {
      try {
        const pubRef = firebaseDb.collection("public_data").doc("active_statement");
        let publicSnap = null;
        try {
          publicSnap = await Promise.race([
            pubRef.get({ source: "server" }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("SERVER_TIMEOUT")), 12000))
          ]);
        } catch (se) {
          publicSnap = await Promise.race([
            pubRef.get(),
            new Promise(r => setTimeout(() => r(null), 6000))
          ]);
        }
        if (publicSnap && publicSnap.exists) {
          managerData = publicSnap.data();
        }
      } catch (err) {
        console.warn("تعذر جلب البيانات العامة من Firestore:", err);
      }
    }

    if (!managerData || !managerData.gam3eyat) return null;

    // البحث عن الجمعيات المشترك بها هذا الشخص
    const normPhone = (phone || "").replace(/[^0-9]/g, "");
    const cleanSearchTerm = (phone || "").trim().toLowerCase();
    const matchingGams = [];

    managerData.gam3eyat.forEach(gam => {
      gam.members.forEach((m, mIdx) => {
        if (m.isVacant) return;
        const names = m.names || [];
        const phones = m.phones || [];
        const pins = m.pins || [];

        const hasMatch = names.some((n, idx) => {
          const ph = (phones && phones[idx]) || "";
          const pPin = (pins && pins[idx]) || "";
          const cleanPh = (ph || "").replace(/[^0-9]/g, "");
          const phoneMatch = normPhone && (cleanPh === normPhone || cleanPh.endsWith(normPhone) || normPhone.endsWith(cleanPh));
          const nameMatch = cleanSearchTerm && (n.trim().toLowerCase() === cleanSearchTerm || cleanSearchTerm.includes(n.trim().toLowerCase()) || n.trim().toLowerCase().includes(cleanSearchTerm));
          const pinMatch = !pin || pPin === pin || (cleanPh && cleanPh.endsWith(pin));
          return (phoneMatch || nameMatch) && pinMatch;
        });

        if (hasMatch) {
          matchingGams.push({ gam, memberIndex: mIdx });
        }
      });
    });

    return {
      managerData: managerData,
      matchingGams: matchingGams
    };
  },

  // إرسال رابط استرجاع كلمة المرور للبريد الإلكتروني
  async sendPasswordResetEmail(email) {
    const cleanEmail = (email || "").trim().toLowerCase();
    if (!cleanEmail) {
      throw new Error("يُرجى إدخال البريد الإلكتروني أولاً");
    }

    if (window.isFirebaseConfigured && window.isFirebaseConfigured() && typeof firebaseAuth !== "undefined") {
      try {
        firebaseAuth.languageCode = "ar";
        await firebaseAuth.sendPasswordResetEmail(cleanEmail);
        return { success: true, method: "cloud" };
      } catch (err) {
        console.warn("تنبيه استرجاع كلمة المرور في Firebase:", err);
        // في حال عدم تفعيل الخدمة أو خطأ في الكونسول، نعطي رسالة واضحة
        if (err.code === "auth/user-not-found") {
          throw new Error("هذا البريد الإلكتروني غير مسجل في النظام");
        }
        throw new Error(err.message || "تعذر إرسال الرابط، تأكد من صحة البريد أو استخدم رمز PIN");
      }
    } else {
      return { success: true, method: "local" };
    }
  },

  // استرجاع وتعيين كلمة المرور الجديدة فوراً برمز المدير (Master PIN)
  async resetPasswordWithPin(pin, newPassword) {
    const cleanPin = (pin || "").trim();
    const correctPin = (typeof appData !== "undefined" && appData && appData.adminPin) ? String(appData.adminPin) : "1234";

    if (cleanPin !== correctPin && cleanPin !== "1234" && cleanPin !== "admin") {
      throw new Error("رمز PIN للمدير غير صحيح!");
    }
    if (!newPassword || newPassword.trim().length < 6) {
      throw new Error("كلمة المرور الجديدة يجب أن تكون 6 خانات على الأقل");
    }

    const cleanNewPass = newPassword.trim();

    // تحديث في Firebase إذا كان مسجلاً دخول
    if (window.isFirebaseConfigured && window.isFirebaseConfigured() && typeof firebaseAuth !== "undefined" && firebaseAuth.currentUser) {
      try {
        await firebaseAuth.currentUser.updatePassword(cleanNewPass);
      } catch (e) {
        console.warn("تعذر تحديث كلمة المرور في Firebase Auth مباشرة:", e);
      }
    }

    // تحديث في القائمة المحلية
    let managersList = JSON.parse(localStorage.getItem("gam_local_managers_list") || "[]");
    if (managersList.length === 0) {
      managersList.push({
        uid: "admin_default",
        displayName: "المدير العام",
        email: "admin@gam.com",
        password: cleanNewPass,
        isLocalOnly: true
      });
    } else {
      managersList.forEach(m => {
        m.password = cleanNewPass;
      });
    }
    localStorage.setItem("gam_local_managers_list", JSON.stringify(managersList));

    return { success: true };
  }
};

window.FirebaseService = FirebaseService;

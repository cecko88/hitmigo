
/*
 * HITMIGO — Публикуване и показване на обяви
 * Версия 6
 *
 * Работи със съществуващата таблица public.ads.
 * Подкатегорията и видът се пазят в attributes.
 */

(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function getDb() {
    if (typeof db === "undefined") {
      throw new Error("Връзката със Supabase не е заредена.");
    }
    return db;
  }

  function getValue(id) {
    const element = $(id);
    return element ? element.value.trim() : "";
  }

  function getAttributeValues() {
    const attributes = {};
    const sellerName = getValue("ad-seller-name");
    if (sellerName) attributes["Име на продавача"] = sellerName;

    document.querySelectorAll("[data-ad-attribute]")
      .forEach((element) => {
        /*
         * Взимаме само активните полета.
         * Скритите полета не трябва да се записват.
         */
        if (
          element.disabled ||
          !element.isConnected ||
          element.closest("[hidden]")
        ) {
          return;
        }

        const key = element.dataset.adAttribute;
        const value = String(element.value || "").trim();

        if (key && value) {
          attributes[key] = value;
        }
      });

    const subcategory = getValue("ad-subcategory");
    const subsubcategory = getValue("ad-subsubcategory");

    if (subcategory) {
      attributes["Подкатегория"] = subcategory;
    }

    const thirdContainer =
      $("ad-subsubcategory-container");

    if (
      subsubcategory &&
      thirdContainer &&
      getComputedStyle(thirdContainer).display !== "none"
    ) {
      attributes["Вид"] = subsubcategory;
    }

    // Only the explicitly consented contact phone is stored on the public ad.
    const showPhone = $("ad-show-phone")?.checked === true;
    const phone = getValue("ad-contact-phone");
    if (showPhone && phone) attributes["Телефон за връзка"] = phone;
    return attributes;
  }

  // Resize photos locally before uploading; no extra service or storage required.
  async function optimizePhoto(file) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return file;
    if (typeof createImageBitmap !== "function") return file;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      const maxSide = 1600;
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.78));
      // Never replace an image with a larger file or an empty conversion.
      if (!blob || !blob.size || blob.size >= file.size) return file;
      return new File([blob], file.name.replace(/\\.[^.]+$/, "") + ".webp", { type: "image/webp" });
    } catch (error) {
      console.warn("Photo optimization unavailable; using original:", error);
      return file;
    } finally {
      if (bitmap && typeof bitmap.close === "function") bitmap.close();
    }
  }

  async function uploadImage(client, userId, file) {
    const imageInput = $("ad-image");

    if (
      !imageInput ||
      !imageInput.files ||
      !imageInput.files.length
    ) {
      return null;
    }

    file = file || imageInput.files[0];

    const allowedMimeTypes = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
      "image/heic": "heic"
    };
    const safeExtension = allowedMimeTypes[file.type];
    if (!safeExtension) {
      throw new Error("Разрешени са само JPG, PNG, WebP, GIF и HEIC снимки.");
    }

    const maxSize = 10 * 1024 * 1024;
    if (!file.size || file.size > maxSize) {
      throw new Error("Снимката трябва да е с размер над 0 и до 10 MB.");
    }

    file = await optimizePhoto(file);
    const uploadExtension = allowedMimeTypes[file.type];

    const uniqueId =
      typeof crypto !== "undefined" &&
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : Date.now() + "-" +
          Math.random().toString(36).slice(2);

    const filePath =
      userId + "/" + uniqueId + "." + uploadExtension;

    const { error } = await client.storage
      .from("ad-images")
      .upload(filePath, file, {
        contentType: file.type,
        upsert: false
      });

    if (error) {
      throw new Error(
        "Грешка при качване на снимката: " +
        error.message
      );
    }

    const { data } = client.storage
      .from("ad-images")
      .getPublicUrl(filePath);

    return data ? data.publicUrl : null;
  }

  function getGallery(ad) {
    const saved = ad?.attributes?._gallery;
    const photos = Array.isArray(saved) ? saved.filter(url => typeof url === "string" && url.startsWith("https://")) : [];
    if (ad?.image_url && !photos.includes(ad.image_url)) photos.unshift(ad.image_url);
    return photos.slice(0, 5);
  }
  async function uploadPhotos(client, userId, existing = []) {
    const files = Array.from($("ad-image")?.files || []);
    if (files.length + existing.length > 5) throw new Error("Можеш да добавиш общо до 5 снимки.");
    const urls = [...existing];
    for (const file of files) {
      const url = await uploadImage(client, userId, file);
      if (url) urls.push(url);
    }
    return urls;
  }
  // Client-side friction only; enforce abuse limits in Supabase as well.
  const POST_COOLDOWN_MS = 45 * 1000;
  function normalizedAdText(value) {
    return String(value || "").trim().replace(/\\s+/g, " ").toLocaleLowerCase("bg");
  }
  function lastPostKey(userId) { return "hitmigo-last-post-" + userId; }
  function checkLocalPostCooldown(userId) {
    try {
      const last = Number(localStorage.getItem(lastPostKey(userId)) || 0);
      const wait = POST_COOLDOWN_MS - (Date.now() - last);
      if (wait > 0) throw new Error("Изчакай още " + Math.ceil(wait / 1000) + " секунди преди следващата обява. Няма ограничение за общия брой обяви.");
    } catch (error) { if (error.message && error.message.startsWith("Изчакай")) throw error; }
  }
  async function checkRecentDuplicate(client, userId, title, description) {
    const { data, error } = await client.from("ads")
      .select("title,description")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) { console.warn("Duplicate check unavailable:", error.message); return; }
    const t = normalizedAdText(title), d = normalizedAdText(description);
    if ((data || []).some(ad => normalizedAdText(ad.title) === t && normalizedAdText(ad.description) === d)) {
      throw new Error("Вече имаш обява със същото заглавие и описание. Вместо дубликат редактирай съществуващата.");
    }
  }
  let publishing = false;

  async function publishAd() {
    if (publishing) return;

    const title = getValue("ad-title");
    const description = getValue("ad-description");
    const priceText = getValue("ad-price");
    const category = getValue("ad-category");
    const city = getValue("ad-city");
    const sellerName = getValue("ad-seller-name");

    if (!title) {
      alert("Въведи заглавие на обявата.");
      return;
    }

    if (!description) {
      alert("Въведи описание на обявата.");
      return;
    }

    if (priceText === "") {
      alert("Въведи цена. За безплатна обява напиши 0.");
      return;
    }

    const price = Number(priceText);

    if (!Number.isFinite(price) || price < 0) {
      alert("Въведи валидна цена.");
      return;
    }

    if (!category) {
      alert("Избери категория.");
      return;
    }

    if (!city) {
      alert("Въведи град.");
      return;
    }
    if (!sellerName) { alert("Въведи име на продавача."); return; }

    const publishButton = $("ad-submit-button");

    try {
      publishing = true;

      if (publishButton) {
        publishButton.disabled = true;
        publishButton.textContent = "Публикуване...";
      }

      const client = getDb();

      const { data: authData, error: authError } =
        await client.auth.getUser();

      if (authError || !authData || !authData.user) {
        throw new Error(
          "Трябва да влезеш в профила си, за да публикуваш."
        );
      }

      const user = authData.user;
      checkLocalPostCooldown(user.id);
      await checkRecentDuplicate(client, user.id, title, description);
      const attributes = getAttributeValues();

      /*
       * Колоните car_brand и car_model
       * се използват само за автомобилни обяви.
       */
      const carBrand =
        category === "Автомобили"
          ? attributes["Марка"] || null
          : null;

      const carModel =
        category === "Автомобили"
          ? attributes["Модел"] || null
          : null;

      const photos = await uploadPhotos(client, user.id);
      const imageUrl = photos[0] || null;
      attributes._gallery = photos;

      const ad = {
        user_id: user.id,
        title: title,
        description: description,
        price: price,
        category: category,
        city: city,
        image_url: imageUrl,
        car_brand: carBrand,
        car_model: carModel,
        attributes: attributes
      };

      const { error: insertError } = await client
        .from("ads")
        .insert(ad);

      if (insertError) {
        throw new Error(
          "Грешка при публикуване: " +
          insertError.message
        );
      }

      try { localStorage.setItem(lastPostKey(user.id), String(Date.now())); } catch (_) {}
      if (Array.isArray(window.dataLayer)) {
        window.dataLayer.push({ event: "hitmigo_ad_published", ad_category: category });
      }
      alert("Обявата е публикувана успешно!");

      [
        "ad-title",
        "ad-description",
        "ad-price",
        "ad-city",
        "ad-contact-phone",
        "ad-seller-name",
        "ad-image"
      ].forEach((id) => {
        const element = $(id);
        if (element) element.value = "";
      });

      const categorySelect = $("ad-category");

      if (categorySelect) {
        categorySelect.value = "";
        categorySelect.dispatchEvent(
          new Event("change", { bubbles: true })
        );
      }

      if ($("ad-show-phone")) $("ad-show-phone").checked = false;
      // The ad is already saved; a refresh failure must not be reported as a publish failure.
      try {
        await loadAds();
        await loadMyAds();
      } catch (refreshError) {
        console.warn("Hitmigo post-publish refresh failed:", refreshError);
      }

    } catch (error) {
      console.error("Hitmigo publish error:", error);

      alert(
        error.message ||
        "Възникна грешка при публикуването."
      );
    } finally {
      publishing = false;

      if (publishButton) {
        publishButton.disabled = false;
        publishButton.textContent = "Публикувай обява";
      }
    }
  }

  function formatPrice(value) {
    const price = Number(value);

    if (!Number.isFinite(price)) {
      return "Цена по договаряне";
    }

    if (price === 0) {
      return "Безплатно";
    }

    return new Intl.NumberFormat("bg-BG", {
      style: "currency",
      currency: "EUR"
    }).format(price);
  }

  function getSearchText() {
    const search = $("ads-search");

    return search
      ? search.value.trim().toLocaleLowerCase("bg")
      : "";
  }

  function matchesSearch(ad, search) {
    if (!search) return true;

    const attributes =
      ad.attributes &&
      typeof ad.attributes === "object"
        ? ad.attributes
        : {};

    const text = [
      ad.title,
      ad.description,
      ad.category,
      ad.city,
      attributes["Подкатегория"],
      attributes["Вид"],
      ad.car_brand,
      ad.car_model
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase("bg");

    return text.includes(search);
  }

  function matchesCategory(ad) {
    const selectedCategory =
      window.hitmigoBrowseCategory || "";

    if (!selectedCategory) {
      return true;
    }

    return ad.category === selectedCategory;
  }

  function matchesSubcategory(ad) {
    const selectedSubcategory =
      window.hitmigoBrowseSubcategory || "";

    if (!selectedSubcategory) {
      return true;
    }

    const attributes =
      ad.attributes &&
      typeof ad.attributes === "object"
        ? ad.attributes
        : {};

    return (
      attributes["Подкатегория"] ===
      selectedSubcategory
    );
  }

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);

    if (className) {
      element.className = className;
    }

    if (text !== undefined && text !== null) {
      element.textContent = String(text);
    }

    return element;
  }

  function renderAd(ad) {
    const card = makeElement("article", "ad-card");

    if (ad.image_url) {
      const image = document.createElement("img");
      image.src = ad.image_url;
      image.alt = ad.title || "Снимка на обява";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";

      image.onerror = () => {
        image.remove();
      };

      card.appendChild(image);
    }

    const heading = makeElement(
      "h3",
      "",
      ad.title || "Обява"
    );
    // Every ad has its own shareable details page.
    if (ad.id) {
      const url = "ad.html?id=" + encodeURIComponent(ad.id);
      const link = makeElement("a", "ad-detail-link", ad.title || "Обява");
      link.href = url;
      heading.replaceChildren(link);
      card.style.cursor = "pointer";
      card.addEventListener("click", (event) => {
        if (event.target.closest("button, a, input, select, textarea")) return;
        window.location.href = url;
      });
    }

    const price = makeElement(
      "p",
      "ad-price",
      formatPrice(ad.price)
    );

    price.style.fontWeight = "bold";
    price.style.color = "#1565c0";
    price.style.fontSize = "19px";

    const attributes =
      ad.attributes &&
      typeof ad.attributes === "object"
        ? ad.attributes
        : {};

    const categoryParts = [
      ad.category,
      attributes["Подкатегория"],
      attributes["Вид"]
    ].filter(Boolean);

    const categoryInfo = makeElement(
      "p",
      "ad-category-info",
      categoryParts.join(" › ")
    );

    categoryInfo.style.color = "#546477";
    categoryInfo.style.fontSize = "14px";

    const city = makeElement(
      "p",
      "ad-city",
      "📍 " + (ad.city || "Неизвестен град")
    );

    const description = makeElement(
      "p",
      "ad-description",
      ad.description || ""
    );

    const categoryBadge = makeElement("span", "ad-category-badge", ad.category || "Други");
    card.append(
      categoryBadge,
      heading,
      price,
      categoryInfo,
      city,
      description
    );

    /*
     * Показваме най-важните характеристики.
     */
    const excludedKeys = [
      "Подкатегория",
      "Вид",
      "Телефон за връзка",
      "_gallery"
    ];

    const details = Object.entries(attributes)
      .filter(([key, value]) => {
        return (
          !excludedKeys.includes(key) &&
          value !== null &&
          value !== undefined &&
          String(value).trim() !== ""
        );
      })
      .slice(0, 8);

    if (details.length) {
      const detailsBox = makeElement(
        "div",
        "ad-details"
      );

      detailsBox.style.fontSize = "14px";
      detailsBox.style.color = "#435268";

      details.forEach(([key, value]) => {
        const line = makeElement(
          "p",
          "",
          key + ": " + value
        );

        line.style.margin = "5px 0";
        detailsBox.appendChild(line);
      });

      card.appendChild(detailsBox);
    }

    if (ad.id && window.HitmigoFavorites) { const favorite = window.HitmigoFavorites.button(ad.id); favorite.style.margin = "8px"; card.appendChild(favorite); }
    if (ad.id && window.HitmigoShare) card.appendChild(window.HitmigoShare.button(ad.id, ad.title));
    return card;
  }

  const ADS_PAGE_SIZE = 24;
  let loadRequestNumber = 0;
  let nextAdsOffset = 0;
  let hasMoreAds = true;
  let loadingMoreAds = false;

  function getMoreAdsButton(container) {
    let button = $("hitmigo-load-more-ads");
    if (!button) {
      button = makeElement("button", "", "Зареди още обяви");
      button.id = "hitmigo-load-more-ads";
      button.type = "button";
      button.style.cssText = "display:block;margin:22px auto;padding:12px 28px;border-radius:10px;cursor:pointer;";
      container.insertAdjacentElement("afterend", button);
      button.addEventListener("click", () => fetchNextAdsPage(loadRequestNumber));
    }
    return button;
  }

  async function fetchNextAdsPage(requestNumber) {
    const container = $("ads-list");
    if (!container || loadingMoreAds || !hasMoreAds || requestNumber !== loadRequestNumber) return;
    const button = getMoreAdsButton(container);
    loadingMoreAds = true;
    button.disabled = true;
    button.textContent = "Зареждане...";
    button.style.display = "block";
    try {
      const client = getDb();
      const search = getSearchText();
      let displayed = 0;
      // Scan source rows in small batches so client-side category/search filters
      // still find matching listings beyond the first 200 records.
      while (displayed < ADS_PAGE_SIZE && hasMoreAds && requestNumber === loadRequestNumber) {
        const { data, error } = await client.from("ads")
          .select("id,title,description,price,category,city,image_url,car_brand,car_model,attributes")
          .eq("is_hidden", false)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(nextAdsOffset, nextAdsOffset + ADS_PAGE_SIZE - 1);
        if (requestNumber !== loadRequestNumber) return;
        if (error) throw new Error(error.message);
        const batch = data || [];
        nextAdsOffset += batch.length;
        if (batch.length < ADS_PAGE_SIZE) hasMoreAds = false;
        for (const ad of batch) {
          if (!matchesCategory(ad) || !matchesSubcategory(ad) || !matchesSearch(ad, search)) continue;
          container.appendChild(renderAd(ad));
          displayed++;
        }
      }
      if (!container.children.length) {
        container.appendChild(makeElement("p", "notice", "Няма намерени обяви по избраните критерии."));
      }
    } catch (error) {
      if (requestNumber !== loadRequestNumber) return;
      console.error("Hitmigo load error:", error);
      if (!container.children.length) container.textContent = "Не успяхме да заредим обявите. " + (error.message || "Опитай отново.");
      else button.textContent = "Грешка — опитай отново";
    } finally {
      if (requestNumber === loadRequestNumber) {
        loadingMoreAds = false;
        button.disabled = false;
        if (button.textContent !== "Грешка — опитай отново") button.textContent = "Зареди още обяви";
        button.style.display = hasMoreAds ? "block" : "none";
      }
    }
  }

  async function loadAds() {
    const container = $("ads-list");
    if (!container) return;
    const requestNumber = ++loadRequestNumber;
    nextAdsOffset = 0;
    hasMoreAds = true;
    loadingMoreAds = false;
    container.replaceChildren();
    const button = getMoreAdsButton(container);
    button.style.display = "none";
    await fetchNextAdsPage(requestNumber);
  }

  /*
   * Публични функции за бутоните
   * и филтрите в index.html.
   */

  async function loadMyAds() {
    const box = $("my-ads-list");
    if (!box) return;
    box.textContent = "Зареждане...";
    const client = getDb();
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError || !auth?.user) { box.replaceChildren(); return; }
    const { data, error } = await client.from("ads")
      .select("id,title,description,price,category,city,image_url,attributes")
      .eq("user_id", auth.user.id).order("created_at", { ascending: false }).limit(200);
    if (error) { box.textContent = "Грешка: " + error.message; return; }
    box.replaceChildren();
    if (!data?.length) { box.textContent = "Все още нямаш обяви."; return; }
    for (const ad of data) {
      const card = renderAd(ad);
      const edit = makeElement("button", "", "Редактирай");
      edit.type = "button";
      edit.addEventListener("click", () => editMyAd(ad));
      const remove = makeElement("button", "secondary-button", "Изтрий");
      remove.type = "button";
      remove.addEventListener("click", () => deleteMyAd(ad));
      card.append(edit, document.createTextNode(" "), remove);
      box.appendChild(card);
    }
  }


  let editingAd = null;
  let savingEdit = false;
  let removeExistingPhoto = false;
  let editingPhotos = [];

  function setField(id, value) {
    const element = $(id);
    if (element) element.value = value ?? "";
  }

  function populateAttributes(attributes) {
    document.querySelectorAll("[data-ad-attribute]").forEach(element => {
      const key = element.dataset.adAttribute;
      const value = attributes[key];
      if (value == null) return;
      if (element.tagName === "SELECT" && !Array.from(element.options).some(o => o.value === String(value))) return;
      element.value = String(value);
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  function resetEditState() {
    document.body.classList.remove("editing-ad");
    editingAd = null;
    removeExistingPhoto = false;
    editingPhotos = [];
    const submit = $("ad-submit-button");
    if (submit) submit.textContent = "Публикувай обява";
    $("ad-cancel-edit")?.classList.add("hidden");
    $("ad-existing-image")?.classList.add("hidden");
    setField("ad-image", "");
    setField("ad-contact-phone", "");
    setField("ad-seller-name", "");
    if ($("ad-show-phone")) $("ad-show-phone").checked = false;
    $("publish-section")?.querySelector("h2")?.replaceChildren(document.createTextNode("Публикувай обява"));
  }

  function cancelAdEdit() {
    resetEditState();
    ["ad-title","ad-description","ad-price","ad-city","ad-contact-phone","ad-seller-name"].forEach(id => setField(id, ""));
    setField("ad-category", "");
    $("ad-category")?.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function editMyAd(ad) {
    try {
      const client = getDb();
      const { data: auth, error: authError } = await client.auth.getUser();
      if (authError || !auth?.user) throw new Error("Влез в профила си.");
      const { data: current, error } = await client.from("ads")
        .select("id,title,description,price,category,city,image_url,attributes")
        .eq("id", ad.id).eq("user_id", auth.user.id).single();
      if (error || !current) throw error || new Error("Обявата не е намерена.");
      editingAd = current;
      removeExistingPhoto = false;
      editingPhotos = getGallery(current);
      setField("ad-title", current.title);
      setField("ad-description", current.description);
      setField("ad-price", current.price);
      setField("ad-city", current.city);
      setField("ad-contact-phone", current.attributes?.["Телефон за връзка"] || "");
      setField("ad-seller-name", current.attributes?.["Име на продавача"] || "");
      if ($("ad-show-phone")) $("ad-show-phone").checked = !!current.attributes?.["Телефон за връзка"];
      setField("ad-category", current.category);
      $("ad-category")?.dispatchEvent(new Event("change", { bubbles: true }));
      const attributes = current.attributes || {};
      setField("ad-subcategory", attributes["Подкатегория"]);
      $("ad-subcategory")?.dispatchEvent(new Event("change", { bubbles: true }));
      setField("ad-subsubcategory", attributes["Вид"]);
      populateAttributes(attributes);
      setField("ad-image", "");
      const imageBox = $("ad-existing-image");
      function refreshExistingPhotos() {
        if (!imageBox) return;
        imageBox.replaceChildren();
        imageBox.classList.toggle("hidden", !editingPhotos.length);
        editingPhotos.forEach((url, index) => {
          const wrap = document.createElement("div");
          wrap.style.cssText = "display:inline-flex;flex-direction:column;align-items:center;margin:6px;gap:5px";
          const img = document.createElement("img");
          img.src = url; img.alt = "Снимка " + (index + 1);
          img.style.cssText = "width:110px;height:90px;object-fit:cover;border-radius:8px";
          const remove = document.createElement("button");
          remove.type = "button"; remove.className = "secondary-button";
          remove.textContent = "Премахни";
          remove.addEventListener("click", () => { editingPhotos.splice(index, 1); refreshExistingPhotos(); });
          wrap.append(img, remove); imageBox.append(wrap);
        });
      }
      refreshExistingPhotos();
      $("publish-section").querySelector("h2").textContent = "Редактирай обява";
      $("ad-submit-button").textContent = "Запази промените";
      $("ad-cancel-edit").classList.remove("hidden");
      if (document.body.classList.contains("profile-page")) {
        document.body.classList.add("editing-ad");
        $("publish-section")?.scrollIntoView({ behavior: "instant", block: "start" });
      } else if (typeof openPublishDialog === "function") {
        openPublishDialog();
      }
    } catch (error) {
      alert("Неуспешно отваряне на обявата: " + error.message);
    }
  }

  async function saveAdEdit() {
    if (!editingAd || savingEdit) return;
    const title = getValue("ad-title");
    const description = getValue("ad-description");
    const priceText = getValue("ad-price");
    const category = getValue("ad-category");
    const city = getValue("ad-city");
    const price = Number(priceText);
    if (!getValue("ad-seller-name")) { alert("Въведи име на продавача."); return; }
    if (!title || !description || !city || !category || !priceText ||
        !Number.isFinite(price) || price < 0) {
      alert("Попълни правилно заглавие, описание, цена, категория и град.");
      return;
    }
    const button = $("ad-submit-button");
    savingEdit = true;
    button.disabled = true;
    button.textContent = "Запазване...";
    try {
      const client = getDb();
      const { data: auth, error: authError } = await client.auth.getUser();
      if (authError || !auth?.user) throw new Error("Влез в профила си.");
      const attributes = getAttributeValues();
      const photos = await uploadPhotos(client, auth.user.id, editingPhotos);
      const imageUrl = photos[0] || null;
      attributes._gallery = photos;
      const changes = {
        title, description, price, category, city,
        attributes, image_url: imageUrl,
        car_brand: category === "Автомобили" ? attributes["Марка"] || null : null,
        car_model: category === "Автомобили" ? attributes["Модел"] || null : null
      };
      const { data, error } = await client.from("ads").update(changes)
        .eq("id", editingAd.id).eq("user_id", auth.user.id).select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("Обявата не е намерена или нямаш право да я редактираш.");
      cancelAdEdit();
      try {
        await Promise.all([loadMyAds(), loadAds()]);
      } catch (refreshError) {
        console.warn("Hitmigo post-edit refresh failed:", refreshError);
      }
      if (typeof closePublishDialog === "function") closePublishDialog();
      alert("Промените са запазени успешно.");
    } catch (error) {
      alert("Неуспешно запазване: " + error.message);
    } finally {
      savingEdit = false;
      button.disabled = false;
      button.textContent = editingAd ? "Запази промените" : "Публикувай обява";
    }
  }

  function submitAdForm() {
    return editingAd ? saveAdEdit() : publishAd();
  }
  window.submitAdForm = submitAdForm;
  window.cancelAdEdit = cancelAdEdit;

  const deletingAdIds = new Set();

  async function deleteMyAd(ad) {
    if (!ad?.id || deletingAdIds.has(ad.id)) return;
    if (!confirm("Сигурен ли си, че искаш да изтриеш обявата „" + ad.title + "“?")) return;
    // Lock before the first await so rapid repeated clicks cannot send duplicate DELETEs.
    if (deletingAdIds.has(ad.id)) return;
    deletingAdIds.add(ad.id);
    try {
      const client = getDb();
      const { data: auth, error: authError } = await client.auth.getUser();
      if (authError || !auth?.user) throw new Error("Влез в профила си.");
      // Resolve only this user's image inside the expected public Storage bucket.
      // Never remove arbitrary URLs or another user's files.
      const imagePaths = [];
      for (const photoUrl of getGallery(ad)) {
        try {
          const url = new URL(photoUrl);
          const marker = "/storage/v1/object/public/ad-images/";
          const index = url.pathname.indexOf(marker);
          if (index !== -1) {
            const path = decodeURIComponent(url.pathname.slice(index + marker.length));
            if (path.startsWith(auth.user.id + "/") && !path.split("/").includes("..")) {
              imagePaths.push(path);
            }
          }
        } catch (parseError) {
          console.warn("Invalid ad image URL:", parseError);
        }
      }
      const { data, error } = await client.from("ads").delete()
        .eq("id", ad.id).eq("user_id", auth.user.id).select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("Обявата не е намерена или нямаш право да я изтриеш.");
      try {
        await Promise.all([loadMyAds(), loadAds()]);
      } catch (refreshError) {
        console.warn("Hitmigo post-delete refresh failed:", refreshError);
      }
      if (imagePaths.length) {
        const { error: storageError } = await client.storage
          .from("ad-images").remove(imagePaths);
        if (storageError) {
          console.error("Hitmigo image cleanup failed:", storageError);
          alert("Обявата е изтрита, но снимката не можа да се премахне от хранилището: " + storageError.message);
        } else {
          alert("Обявата е изтрита успешно.");
        }
      } else {
        alert(getGallery(ad).length
          ? "Обявата е изтрита. Снимката не е разпозната като файл от твоята папка в хранилището."
          : "Обявата е изтрита успешно.");
      }
    } catch (error) {
      alert("Неуспешно изтриване: " + error.message);
    } finally {
      deletingAdIds.delete(ad.id);
    }
  }
  window.loadMyAds = loadMyAds;

  window.publishAd = publishAd;
  window.loadAds = loadAds;
})();
        

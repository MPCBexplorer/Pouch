/*
 * Copyright 2026 MPCBexplorer
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.pouch.handler;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.pouch.*;
import com.pouch.model.WishItem;
import com.pouch.service.WishlistService;
import com.pouch.store.JsonStore;
import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class WishlistHandler implements Handler {
    private final JsonStore store;
    private final WishlistService svc;
    public WishlistHandler(JsonStore s) { this.store = s; this.svc = new WishlistService(s); }

    @Override
    public void handle(HttpExchange ex, Map<String, String> pp) throws IOException {
        String m = ex.getRequestMethod();
        if (pp.containsKey("id")) {
            String id = pp.get("id");
            if ("GET".equals(m)) {
                WishItem w = store.findWish(id);
                if (w == null) throw new HttpError(404, "wish_not_found", "wish item not found: " + id);
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("item", w);
                out.put("summary", svc.summary());
                Respond.json(ex, 200, out);
                return;
            }
            if ("PATCH".equals(m)) {
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("item", svc.update(id, Requests.readBody(ex)));
                out.put("summary", svc.summary());
                Respond.json(ex, 200, out);
                return;
            }
            if ("DELETE".equals(m)) {
                svc.delete(id);
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("summary", svc.summary());
                Respond.json(ex, 200, out);
                return;
            }
        } else {
            if ("GET".equals(m)) {
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("items", svc.list());
                out.put("summary", svc.summary());
                Respond.json(ex, 200, out);
                return;
            }
            if ("POST".equals(m)) {
                // 批量导入：POST /api/wishlist/import  body: [...wish bodies...]
                if ("import".equals(pp.get("_suffix"))) {
                    JsonArray arr = Requests.readBodyArray(ex);
                    List<WishItem> imported = new ArrayList<>();
                    for (JsonElement el : arr) {
                        if (el.isJsonObject()) {
                            imported.add(svc.create(el.getAsJsonObject()));
                        }
                    }
                    Map<String, Object> out = new LinkedHashMap<>();
                    out.put("imported", imported.size());
                    out.put("items", imported);
                    out.put("summary", svc.summary());
                    Respond.json(ex, 200, out);
                    return;
                }
                JsonObject b = Requests.readBody(ex);
                WishItem w = svc.create(b);
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("item", w);
                out.put("summary", svc.summary());
                Respond.json(ex, 201, out);
                return;
            }
        }
        Respond.error(ex, 405, "method_not_allowed", "unsupported " + m);
    }
}

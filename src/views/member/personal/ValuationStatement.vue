<template>
  <!-- Intended user: sister (värdering) (personal app — #4184 IA) -->
  <div class="valuation-view page">
    <ApplicationHeader title="Värdeutlåtande" back-to="/member" back-label="Member" />
    <!-- The tool is Jenny's, and an admin's (operator, c87411 on system_3
         #12886). A member who is not its owner gets the refusal every Swedish
         personal app gives, and nothing else: no tabs, no drop zone, and no
         request to commander (system_3 #14344, UX walk 2026-12-14 AM.1). The
         hub's own rule decides, so the page and its card never disagree. The
         server enforces the same rule (#14343). -->
    <ReadState
      v-if="!ownsTool"
      state="refused"
      :heading="refusalWords.heading"
      :message="refusalWords.message"
      data-test="valuation-read-state"
    />
    <template v-else>
    <h2 v-if="activeTab === 'create'" class="page-subtitle">
      Skapa ett värdeutlåtande från PDF-underlag
    </h2>
    <h2 v-else-if="activeTab === 'history'" class="page-subtitle">
      Tidigare värderingar
    </h2>
    <h2 v-else-if="activeTab === 'about'" class="page-subtitle">
      Om verktyget
    </h2>

    <!-- Top-level tab switch. Three tabs share this component:
         'Skapa' (the upload → review → klart wizard), 'Tidigare
         värderingar' (persisted-iterations browser, backed by
         /api/commander/valuation-statement/processed*), and 'Om
         verktyget' (transparency view of the field-first extractor
         registry, rendered from the build-time JSON snapshot in
         src/resources/valuationAbout.json). The wizard and the
         history tab share state so Edit can hand a row's final_values
         straight back into the existing review step without
         unmounting it. -->
    <!-- The three top-level views are a real tab pattern — each member
         switches a named panel below — so the strip declares as="tabs"
         (§3.89 Q1) and the panels now carry role="tabpanel" + the ids the
         members reference. The 'Tidigare värderingar' member keeps its
         load-on-open side effect via selectTab, which the old per-button
         @click carried. -->
    <div class="tab-nav">
      <AspSegmented
        :options="tabOptions"
        :model-value="activeTab"
        as="tabs"
        aria-label="Värdeutlåtande-vyer"
        @update:model-value="selectTab"
      />
    </div>

    <div v-if="activeTab === 'create'" id="vs-panel-create" role="tabpanel">

    <!-- Step 1: Upload -->
    <ValuationStep v-if="step === 'upload'" title="1. Ladda upp underlag" wide>
      <p class="muted">
        Släpp en eller flera PDF-filer här eller välj från datorn. Verktyget
        identifierar automatiskt vilken typ av dokument det är (datavärdering,
        lägenhetsförteckning, eller fastighetsutdrag) — släpp gärna alla
        underlag samtidigt.
      </p>

      <div
        class="dropzone"
        :class="{ dragging: isDragging }"
        @dragenter.prevent="isDragging = true"
        @dragover.prevent
        @dragleave.prevent="isDragging = false"
        @drop.prevent="onDrop"
        @click="onDropzoneClick"
      >
        <input
          ref="fileInput"
          type="file"
          multiple
          accept="application/pdf,.pdf"
          @change="onFilesPicked"
          style="display: none"
        />
        <div v-if="!uploadedFiles.length" class="dropzone-empty">
          <svg
            class="multi-file-icon"
            width="64"
            height="64"
            viewBox="0 0 64 64"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <!-- Stacked-document glyph: three offset rectangles signalling
                 "drop several files here", not a single sheet. -->
            <rect x="10" y="14" width="30" height="38" rx="3"
                  stroke="currentColor" stroke-width="2" fill="none" opacity="0.45" />
            <rect x="17" y="10" width="30" height="38" rx="3"
                  stroke="currentColor" stroke-width="2" fill="none" opacity="0.7" />
            <rect x="24" y="6" width="30" height="38" rx="3"
                  stroke="currentColor" stroke-width="2" fill="none" />
            <path d="M30 18 H48 M30 26 H48 M30 34 H42"
                  stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
          <p class="dropzone-headline">Släpp en eller flera PDF-filer här</p>
          <p class="muted small">eller klicka för att välja (du kan välja flera samtidigt)</p>
        </div>
        <div v-else class="file-list-wrapper" @click.stop>
          <div class="file-list-header">
            <span class="file-count">
              {{ uploadedFiles.length }}
              {{ uploadedFiles.length === 1 ? 'fil vald' : 'filer valda' }}
            </span>
            <!-- HELD native (#4513), same gap as NodeDetailPanel's .btn-link
                 pair: this is a text link in a header run, --brand-primary ink
                 at --text-sm with padding: 0 and no box. AspButton's four
                 variants (AspButton.vue:8, a closed validator) each draw a
                 padded box, so the port would put a pill next to the "N filer
                 valda" count. Needs a `link` variant in the DS — filed as
                 DS gap #4514, so this hold has an owner. Note the row
                 BELOW this one is already ported — the per-file remove control
                 is AspButton variant="ghost" size="icon" — so the stopping
                 point here is the shape of the control, not the file. -->
            <button
              type="button"
              class="link-button"
              @click="$refs.fileInput.click()"
            >
              + Lägg till fler
            </button>
          </div>
          <ul class="file-list">
            <li v-for="(f, idx) in uploadedFiles" :key="f.name">
              <span class="file-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
                     xmlns="http://www.w3.org/2000/svg">
                  <path d="M14 3 H7 a2 2 0 0 0 -2 2 V19 a2 2 0 0 0 2 2 H17
                           a2 2 0 0 0 2 -2 V8 z M14 3 V8 H19"
                        stroke="currentColor" stroke-width="2"
                        stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="file-name">{{ f.name }}</span>
              <span class="file-size">{{ formatBytes(f.size) }}</span>
              <AspButton
                variant="ghost"
                size="icon"
                :aria-label="`Ta bort ${f.name}`"
                @click="removeFile(idx)"
              >
                ×
              </AspButton>
            </li>
          </ul>
        </div>
      </div>

      <div v-if="uploadError" class="error-text">{{ uploadError }}</div>

      <div class="step-actions step-actions--centered">
        <AspButton
          variant="primary"
          @click="doExtract"
          :disabled="!uploadedFiles.length"
        >
          Extrahera värden →
        </AspButton>
        <!-- #5914: a way into the review form with no readable document, or
             none at all. Deliberately NOT gated on uploadedFiles.length — that
             is the whole point — so it is reachable from a cold Skapa tab. -->
        <AspButton
          variant="secondary"
          @click="startManualEntry"
          data-testid="manual-entry"
        >
          Fyll i för hand →
        </AspButton>
      </div>
      <p class="muted step-actions__hint">
        Ingen läsbar PDF? Fyll i värdena för hand — samma formulär, tomt att fylla i.
      </p>
    </ValuationStep>

    <!-- Step 2: Extracting (progress bar + cycling status) -->
    <ValuationStep v-if="step === 'extracting'" title="2. Extraherar värden">
      <div class="progress-bar" role="progressbar" aria-busy="true" :aria-label="extractingStatus">
        <div class="progress-bar__fill"></div>
      </div>
      <p class="progress-status" aria-live="polite">{{ extractingStatus }}</p>
      <ul class="progress-files">
        <li v-for="f in uploadedFiles" :key="f.name"
            :data-testid="`file-status-${(fileStatus[f.name] && fileStatus[f.name].state) || 'processing'}`">
          <span class="file-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
                 xmlns="http://www.w3.org/2000/svg">
              <path d="M14 3 H7 a2 2 0 0 0 -2 2 V19 a2 2 0 0 0 2 2 H17
                       a2 2 0 0 0 2 -2 V8 z M14 3 V8 H19"
                    stroke="currentColor" stroke-width="2"
                    stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <span>{{ f.name }}</span>
          <!-- #5972: each file carries its own extract request, so each shows
               its own state as that request settles. -->
          <span v-if="fileStatus[f.name] && fileStatus[f.name].state === 'done'"
                class="file-state file-state--done">✓ klar</span>
          <span v-else-if="fileStatus[f.name] && fileStatus[f.name].state === 'failed'"
                class="file-state file-state--failed">✕ {{ fileStatus[f.name].reason }}</span>
          <span v-else class="file-state file-state--processing" aria-live="polite">bearbetar…</span>
        </li>
      </ul>
    </ValuationStep>

    <!-- Step 3: Review -->
    <ValuationStep v-if="step === 'review'" title="3. Granska och justera" wide>
      <!-- #6006: the fastighetsutdrag shows the property is samintecknad (a
           mortgage also encumbers another property). About the property, not the
           extraction, so it leads the stack, and it stays after the modal that
           announced it is closed. -->
      <div
        v-if="samintecknadDocs.length"
        class="extract-warning"
        role="status"
        data-testid="samintecknad-warning"
      >
        <AspBadge status="caution" size="sm">OBS! samintecknad</AspBadge>
        <div>
          <p class="extract-warning__lead">
            <strong>{{ samintecknadDocs.map(d => d.filename).join(', ') }}</strong>
            visar att fastigheten är samintecknad.
          </p>
          <p
            v-for="line in samintecknadSummary"
            :key="line"
            class="extract-warning__hint"
          >{{ line }}</p>
        </div>
      </div>

      <!-- AspModal, Options API: Back-close binds via overlayHistoryWatch on
           samintecknadModalOpen, since the directive cannot reach AspModal's
           teleported root (#4446, the GameTimeline pattern). -->
      <AspModal
        :open="samintecknadModalOpen"
        title="OBS! samintecknad"
        size="sm"
        @update:open="(open) => (open ? null : closeSamintecknadModal())"
      >
        <div data-testid="samintecknad-modal">
          <p>
            Fastigheten verkar vara samintecknad — en eller flera inteckningar
            belastar även en annan fastighet.
          </p>
          <ul class="samintecknad-list">
            <li v-for="line in samintecknadSummary" :key="line">{{ line }}</li>
          </ul>
          <p class="muted">
            Kontrollera pantbreven innan du går vidare. Varningen ligger kvar
            överst i granskningen.
          </p>
        </div>
        <template #footer>
          <AspButton variant="primary" @click="closeSamintecknadModal">Jag förstår</AspButton>
        </template>
      </AspModal>

      <!-- #8419: Jenny has valued this property before (a client re-sent the
           case). About the property, so it sits with the samintecknad banner,
           ahead of the extraction-quality ones. Informs only; nothing waits on
           it. -->
      <div
        v-if="priorMatches.length"
        class="extract-warning"
        role="status"
        data-testid="prior-valuation-warning"
      >
        <AspBadge status="caution" size="sm">Värderad tidigare</AspBadge>
        <div>
          <p class="extract-warning__lead">
            Du har värderat <strong>{{ reviewedFields.objekt || reviewedFields.objekt_short }}</strong>
            tidigare.
          </p>
          <ul class="prior-list">
            <!-- Each piece is unbreakable: "· <value>" keeps its dot (no
                 dangling "·" at 390), "± <interval>" keeps its sign. A line
                 breaks only at a "·" or before "±" — the range then leads its
                 own line; at desktop the estimate stays on one (c51968). -->
            <li
              v-for="m in priorMatchesShown"
              :key="m.id"
              data-testid="prior-valuation-item"
            >
              <span class="prior-seg">{{ m.date }}</span>
              {{ ' ' }}<span class="prior-seg">·&nbsp;<strong class="prior-amount">{{ formatAmount(m.value) || 'inget marknadsvärde' }}</strong></span>
              <template v-if="m.value && m.interval">{{ ' ' }}<span class="prior-seg"><strong class="prior-amount">±&nbsp;{{ formatAmount(m.interval) }}</strong></span></template>
              <template v-if="renamedName(m)">{{ ' ' }}·&nbsp;{{ renamedName(m) }}</template>
            </li>
          </ul>
          <p v-if="priorMatches.length > priorMatchesShown.length" class="extract-warning__hint">
            +{{ priorMatches.length - priorMatchesShown.length }} till under Tidigare värderingar.
          </p>
        </div>
      </div>

      <!-- #5972: one file failed while at least one other succeeded. Its result
           is not silently dropped: name the file and why, and keep the rest so
           the operator does not lose the whole upload to one slow document. -->
      <div
        v-if="fileFailures.length"
        class="extract-warning"
        role="status"
        data-testid="file-failures-warning"
      >
        <AspBadge status="caution" size="sm">Delvis misslyckad</AspBadge>
        <div>
          <p class="extract-warning__lead">
            <strong>{{ fileFailures.map(f => f.name).join(', ') }}</strong>
            kunde inte läsas in — {{ fileFailures.map(f => f.reason).join('; ') }}.
            Övriga filer lästes in och värdena nedan kommer från dem; ladda upp
            den saknade filen på nytt om du vill komplettera.
          </p>
        </div>
      </div>

      <!-- #5362: an extraction that recognised nothing used to arrive here as
           a blank form with no explanation, and the operator typed all 18
           fields without knowing anything had gone wrong. -->
      <div
        v-if="unreadableDocs.length"
        class="extract-warning"
        role="status"
        data-testid="extract-warning"
      >
        <AspBadge status="caution" size="sm">Inget hittades</AspBadge>
        <div>
          <p class="extract-warning__lead">
            Inga värden kunde läsas ur
            <strong>{{ unreadableDocs.map(d => d.filename).join(', ') }}</strong>.
            Fälten nedan är tomma därför — inte för att underlaget saknar dem.
          </p>
          <p v-if="unreadableIsReprintedVector" class="extract-warning__hint" data-testid="extract-warning-hint">
            Filen ser ut att vara en digitalt skapad PDF som skrivits ut till
            PDF på nytt, så textlagret har gått förlorat. Ladda upp originalfilen
            i stället — den går att läsa in direkt, utan OCR.
          </p>
          <p v-else-if="unreadableIsScan" class="extract-warning__hint" data-testid="extract-warning-hint">
            Inget kunde läsas ur filen — det ser ut som en skanning eller ett
            foto snarare än en digitalt skapad PDF. En textbaserad export av
            samma underlag går att läsa.
          </p>
          <p v-else class="extract-warning__hint" data-testid="extract-warning-hint">
            Kontrollera att du laddat upp rätt rapporttyp. Går det inte, skicka
            filen vidare så kan underlagstypen läggas till — du behöver inte
            fylla i allt för hand varje gång.
          </p>
        </div>
      </div>

      <div
        v-if="ocrRecoveredDocs.length"
        class="extract-warning"
        role="status"
        data-testid="extract-ocr-warning"
      >
        <AspBadge status="caution" size="sm">Lästes med OCR</AspBadge>
        <div>
          <p class="extract-warning__hint" data-testid="extract-ocr-hint">
            Vissa värden lästes med OCR ur
            <strong>{{ ocrRecoveredDocs.map(d => d.filename).join(', ') }}</strong>
            (en skannad eller omtryckt PDF) och kan innehålla fel — kontrollera
            dem mot originalet innan du sparar. Finns en digitalt skapad
            originalfil läses den in utan OCR.
          </p>
        </div>
      </div>

      <div
        v-if="incompleteDocs.length"
        class="extract-warning"
        role="status"
        data-testid="extract-incomplete-warning"
      >
        <AspBadge status="caution" size="sm">Fält saknas</AspBadge>
        <div>
          <p class="extract-warning__hint" data-testid="extract-incomplete-hint">
            Vissa förväntade fält lästes inte ur
            <strong>{{ incompleteDocs.map(d => d.filename).join(', ') }}</strong>
            — <strong>{{ incompleteMissedLabels }}</strong>. De är tomma nedan för
            att extraheringen missade dem, inte för att underlaget saknar dem —
            fyll i dem för hand.
          </p>
        </div>
      </div>

      <p class="muted">
        Klicka på ett värde för att redigera. Färgerna visar konfidensgrad:
        <span class="chip confident">säker</span>
        <span class="chip uncertain">osäker</span>
        <span class="chip manual">manuell</span>
        <span class="chip not-found">saknas</span>
      </p>

      <fieldset class="field-block">
        <legend>Värderingsobjekt</legend>
        <div class="field-row" :class="confClass('objekt')">
          <label>Objekt</label>
          <AspInput v-model="reviewedFields.objekt" @input="markManual('objekt')" />
        </div>
        <div class="field-row" :class="confClass('objekt_short')">
          <label>Objekt (i löptext)</label>
          <AspInput v-model="reviewedFields.objekt_short" @input="markManual('objekt_short')" />
        </div>
        <div class="field-row" :class="confClass('adress')">
          <label>Adress</label>
          <AspInput v-model="reviewedFields.adress" @input="markManual('adress')" />
        </div>
        <div class="field-row" :class="confClass('kommun')">
          <label>Kommun</label>
          <AspInput v-model="reviewedFields.kommun" @input="markManual('kommun')" />
        </div>
        <div class="field-row" :class="confClass('upplatelseform')">
          <label>Upplåtelseform</label>
          <AspSelect
            :model-value="reviewedFields.upplatelseform"
            :options="upplatelseformOptions"
            aria-label="Upplåtelseform"
            @update:model-value="v => { reviewedFields.upplatelseform = v; markManual('upplatelseform') }"
          />
        </div>
      </fieldset>

      <fieldset class="field-block">
        <legend>Källdokument (datum)</legend>
        <div class="field-row field-row--date" :class="confClass('datavardering_date')">
          <AspDateInput v-model="reviewedFields.datavardering_date" label="Datavärdering" clearable clear-label="Rensa" empty-text="Inget datum" @input="markManual('datavardering_date')" />
        </div>
        <div class="field-row field-row--date" :class="confClass('fastighetsutdrag_date')">
          <AspDateInput v-model="reviewedFields.fastighetsutdrag_date" label="Fastighetsutdrag" clearable clear-label="Rensa" empty-text="Inget datum" @input="markManual('fastighetsutdrag_date')" />
        </div>
        <div class="field-row field-row--date" :class="confClass('lagenhetsforteckning_date')">
          <AspDateInput v-model="reviewedFields.lagenhetsforteckning_date" label="Lägenhetsförteckning" clearable clear-label="Rensa" empty-text="Inget datum" @input="markManual('lagenhetsforteckning_date')" />
        </div>
        <p class="muted small">
          Tomma datum tas bort från beskrivningstexten i det färdiga underlaget.
        </p>
      </fieldset>

      <fieldset class="field-block">
        <legend>Värdebedömning</legend>
        <div class="field-row" :class="confClass('likviditet')">
          <label>Likviditet</label>
          <AspSelect
            :model-value="reviewedFields.likviditet"
            :options="likviditetOptions"
            aria-label="Likviditet"
            @update:model-value="v => { reviewedFields.likviditet = v; markManual('likviditet') }"
          />
        </div>
        <div class="field-row prior-hinted" :class="confClass('marknadsvarde_kr')">
          <label>Marknadsvärde (kr)</label>
          <!-- #8419: the earlier value where the new one is typed — the
               moment the warning is for; the banner is a scroll away. AspInput's
               own hint: under the input at its left edge, and in the input's
               accessible description. Reference text, not validation. -->
          <AspInput
            inputmode="numeric"
            v-model="reviewedFields.marknadsvarde_kr"
            placeholder="3 050 000"
            :hint="priorHint"
            @input="onAmountInput('marknadsvarde_kr', $event)"
          />
        </div>
        <div class="field-row" :class="confClass('intervall_kr')">
          <label>Intervall ± (kr)</label>
          <AspInput
            inputmode="numeric"
            v-model="reviewedFields.intervall_kr"
            placeholder="50 000"
            @input="onAmountInput('intervall_kr', $event)"
          />
        </div>
        <div class="field-row field-row--top" :class="confClass('bilder_note')">
          <label>Anteckning om bilder/skick</label>
          <!-- One grid cell, so the box starts at the textarea's left edge in
               both the two-column row and the phone's single column. -->
          <div class="field-stack">
            <AspTextarea
              v-model="reviewedFields.bilder_note"
              :rows="2"
              :max-rows="8"
              placeholder="Lämna tom om inget ska läggas till"
              @input="markManual('bilder_note')"
            />
            <!-- #8420: the tick writes the sentence into the note above (and
                 takes only it out again), so the field shows what the document
                 will say and a saved valuation keeps it. -->
            <AspCheckbox
              class="checkbox-row"
              :model-value="bilderFranKund"
              label="Bilder från kund har tagits i beaktning"
              data-testid="bilder-fran-kund"
              @update:model-value="setBilderFranKund"
            />
          </div>
        </div>
      </fieldset>

      <!--
        The "Jämförbara försäljningar (från Datavärdering)" comparable-
        sales decision-support block used to sit here. Removed 2026-07-08
        (system_3 task #1828) because the block overflowed horizontally
        and broke navigation on the whole page. The underlying data —
        comparable_sales rows from /extract — is still returned by the
        commander API and is still emitted into the generated docx (the
        renderer path is independent of this on-screen view). A future
        change can re-add an on-screen decision-support view with proper
        width containment (bounded card strip inside its own overflow-x
        island, no per-metric RangeCharts pushing past the wrapper).
      -->

      <fieldset class="field-block">
        <legend>Utfärdare</legend>
        <div class="field-row" :class="confClass('ort')">
          <label>Ort (valfri)</label>
          <AspInput v-model="reviewedFields.ort" placeholder="Lämna tom för enbart datum" @input="markManual('ort')" />
        </div>
        <div class="field-row field-row--date" :class="confClass('datum')">
          <AspDateInput v-model="reviewedFields.datum" label="Datum" empty-text="Inget datum" @input="markManual('datum')" />
        </div>
        <div class="field-row" :class="confClass('maklare_namn')">
          <label>Mäklarens namn</label>
          <AspInput v-model="reviewedFields.maklare_namn" @input="markManual('maklare_namn')" />
        </div>
        <div class="field-row" :class="confClass('maklare_titel')">
          <label>Titel/funktion</label>
          <AspInput v-model="reviewedFields.maklare_titel" @input="markManual('maklare_titel')" />
        </div>
        <div class="field-row" :class="confClass('foretag')">
          <label>Företagets namn</label>
          <AspInput v-model="reviewedFields.foretag" @input="markManual('foretag')" />
        </div>
        <!-- Ported on a measurement, not on #4477's precedent. That task HELD
             a native checkbox because AspCheckbox's --border-subtle measures
             1.26:1 on a near-white page (DS defect #4482). This one sits inside
             .field-block on --surface-card, dark in both themes, where the
             native's #000 boundary measured 2.09:1 — under WCAG 1.4.11's 3:1
             floor — and the DS box's near-white fill carries the edge instead.
             Same surround, same result as #4479's goals panel. -->
        <AspCheckbox
          class="checkbox-row"
          v-model="saveOperatorDefaults"
          label="Spara ort, namn, titel och företag som standard för nästa gång"
        />
      </fieldset>

      <!-- Per-source extraction provenance (collapsible) -->
      <details class="provenance">
        <summary>Visa rådata från extraheringen</summary>
        <div v-for="d in extractedDocs" :key="d.filename" class="provenance-doc">
          <h5>{{ d.filename }} <span class="muted">({{ provenanceSourceClass(d) || '—' }})</span></h5>
          <!-- #8423: raw data may be wider than a phone; it scrolls in its own
               island, never the page. -->
          <div class="provenance-scroll">
            <table>
              <tbody>
                <tr v-for="f in d.fields" :key="f.key">
                  <td class="provenance-key">{{ f.key }}</td>
                  <td>{{ f.value || '—' }}</td>
                  <td><span class="chip" :class="f.confidence">{{ f.confidence }}</span></td>
                  <td class="muted small">s. {{ f.source_page ?? '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </details>

      <div v-if="generateError" class="error-text">{{ generateError }}</div>

      <div class="action-row">
        <AspButton variant="secondary" @click="resetFlow">Avbryt</AspButton>
        <AspButton variant="primary" @click="doGenerate">
          Generera värdeutlåtande →
        </AspButton>
      </div>
    </ValuationStep>

    <!-- Step 4: Generating (progress bar + cycling status) -->
    <ValuationStep v-if="step === 'generating'" title="4. Genererar värdeutlåtande">
      <div class="progress-bar progress-bar--lg" role="progressbar" aria-busy="true" :aria-label="generatingStatus">
        <div class="progress-bar__fill"></div>
      </div>
      <p class="progress-status" aria-live="polite">{{ generatingStatus }}</p>
    </ValuationStep>

    <!-- Step 5: Done -->
    <ValuationStep v-if="step === 'done'" title="Klart!">
      <p>Värdeutlåtandet är klart att ladda ner.</p>
      <p v-if="!pdfUrl" class="muted small">
        PDF-konvertering inte tillgänglig på servern just nu — ladda ner .docx-filen istället; den kan öppnas i Word eller LibreOffice och sparas som PDF därifrån vid behov.
      </p>
      <div class="done-actions">
        <a
          v-if="pdfUrl"
          class="btn-primary"
          :href="pdfUrl"
          :download="pdfFilename"
        >
          Ladda ner .pdf
        </a>
        <a
          class="btn-primary"
          :href="docxUrl"
          :download="docxFilename"
        >
          Ladda ner .docx
        </a>
        <AspButton variant="secondary" @click="resetFlow">Skapa ett nytt</AspButton>
      </div>
    </ValuationStep>

    </div><!-- /tab=create -->

    <!-- 'Tidigare värderingar' tab: list view backed by /api/commander/
         valuation-statement/processed*. Persists when the wizard reaches
         the Done step; PATCH on Edit save (edit-in-place per operator
         decision 2026-06-24 — no history snapshots). -->
    <div v-if="activeTab === 'history'" id="vs-panel-history" role="tabpanel" class="history-tab">
      <div class="history-toolbar">
        <AspButton
          type="button"
          variant="secondary"
          :disabled="!processedRows.length"
          @click="exportCsv"
        >
          Exportera alla till CSV
        </AspButton>
        <AspButton
          type="button"
          variant="secondary"
          @click="loadProcessed"
          :aria-label="'Ladda om listan'"
        >
          ⟳ Ladda om
        </AspButton>
      </div>

      <p v-if="processedLoading" class="muted">Laddar…</p>
      <p v-else-if="processedError" class="error-text">{{ processedError }}</p>
      <p v-else-if="!processedRows.length" class="muted">
        Inga sparade värderingar än — slutförda iterationer dyker upp här automatiskt.
      </p>

      <table v-else-if="!narrow" class="history-table" data-test="history-table">
        <thead>
          <tr>
            <th>Namn</th>
            <th>Skapad</th>
            <th>Fastighet</th>
            <th>Adress</th>
            <th>Marknadsvärde</th>
            <th class="actions-col">Åtgärder</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in processedRows" :key="row.id" :data-test-row-id="row.id">
            <td>
              <!-- HELD native, and `text` is inside AspInput's §3.85 allowlist,
                   so this is a choice rather than a limit. This is an
                   edit-in-place affordance (§3.69/§3.72/§3.81): it must read as
                   a table cell at rest and reveal its box only on hover and
                   focus. AspInput draws its box at rest by contract — that is
                   what makes it a field — so adopting it here would put a
                   permanent control box in every row of a read-scanned table
                   and change what the table is, not just what it looks like.
                   The affordance is the reason; if the DS ever grows a quiet
                   variant, this is its first consumer. -->
              <input
                type="text"
                class="history-name-input"
                :value="row.name"
                @change="renameProcessed(row, $event.target.value)"
                :aria-label="'Namn för värdering ' + row.name"
              />
            </td>
            <td class="nowrap">{{ formatRowDate(row.created_at) }}</td>
            <td>{{ rowPreview(row, 'fastighetsbeteckning') || rowPreview(row, 'objekt_short') || '—' }}</td>
            <td>{{ rowPreview(row, 'adress') || '—' }}</td>
            <td class="nowrap">{{ rowPreview(row, 'marknadsvarde_kr') || '—' }}</td>
            <td class="actions-cell">
              <!-- Single kebab/popover replaces the four inline action
                   buttons (#1173) so the Name column has room for the
                   row to stay on one line. The menu items themselves
                   carry the same labels the e2e tests select by. -->
              <!-- The `open` class went with the .row-menu.open trigger rule
                   this port deleted; aria-expanded on the trigger is the open
                   state now, and .row-menu-popover is still the popover hook. -->
              <div class="row-menu">
                <AspButton
                  variant="ghost"
                  size="icon"
                  class="row-menu-trigger"
                  :aria-haspopup="'menu'"
                  :aria-expanded="openMenuRowId === row.id"
                  :aria-label="'Åtgärder för ' + row.name"
                  @click.stop="toggleRowMenu(row.id)"
                >⋮</AspButton>
                <div
                  v-if="openMenuRowId === row.id"
                  class="row-menu-popover"
                  role="menu"
                  @click.stop
                >
                  <!-- HELD native, all four (#4513). Each carries
                       role="menuitem" inside the role="menu" popover above, and
                       they render as full-width left-aligned rows. AspButton
                       would take the role fine (attrs fall through to its root
                       <button>), but it is a centred inline-flex pill with its
                       own radius and padding — four of them would be four pills
                       stacked in a 140px popover, not a menu.
                       The near-miss is AspList variant="interactive" +
                       AspListItem, whose .list-item__inner already IS a
                       full-width, text-align:start, background:none <button>.
                       What it cannot do is carry the roles these four already
                       have: AspList's <ul> and AspListItem's <li> and inner
                       <button> are hard-coded with no role override, and
                       AspListItem forwards no attrs (no inheritAttrs:false, no
                       v-bind="$attrs", unlike AspInput/AspTextarea/AspTooltip),
                       so role="menuitem" would land on the <li> and the
                       accessibility tree would silently go wrong while the
                       markup looked migrated. Filed as DS gap #4515; #4246 is
                       app-side only. Same call as TreeSwitcher's .btn-new-tree
                       footer row. The TRIGGER for this menu is
                       already AspButton variant="ghost" size="icon" — see the
                       kebab above. -->
                  <button type="button" role="menuitem" class="row-menu-item" @click="runRowAction(row, 'edit')">Redigera</button>
                  <button type="button" role="menuitem" class="row-menu-item" @click="runRowAction(row, 'docx')">.docx</button>
                  <button type="button" role="menuitem" class="row-menu-item" @click="runRowAction(row, 'pdf')">.pdf</button>
                  <button type="button" role="menuitem" class="row-menu-item row-menu-item--danger" @click="runRowAction(row, 'delete')">Radera</button>
                </div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- #8465: below 640px each valuation is a card (§3.114 decision 6) —
           the six-column table scrolled a phone sideways by 309px, and a
           scroll island would clip the menu's popover. What the valuation is
           leads: the property, and its value flush right; then when it was
           made and where. The name field and the menu — what Jenny can do —
           close the card. Same controls, handlers and hooks as the table row. -->
      <ul v-else class="history-cards" aria-label="Tidigare värderingar" data-test="history-cards">
        <li
          v-for="row in processedRows"
          :key="row.id"
          class="history-card"
          :data-test-row-id="row.id"
        >
          <div class="history-card__top">
            <span class="history-card__property">{{ rowPreview(row, 'fastighetsbeteckning') || rowPreview(row, 'objekt_short') || '—' }}</span>
            <span v-if="rowPreview(row, 'marknadsvarde_kr')" class="history-card__value">{{ rowPreview(row, 'marknadsvarde_kr') }} kr</span>
          </div>
          <!-- Two unbreakable pieces, so a narrow line breaks only before the
               "·", never inside the date-time or the address. -->
          <span class="history-card__meta"><span class="nowrap history-card__when">{{ formatRowDate(row.created_at) }}</span><template v-if="rowPreview(row, 'adress')">{{ ' ' }}<span class="nowrap">· {{ rowPreview(row, 'adress') }}</span></template></span>
          <div class="history-card__actions">
            <!-- The table's held native (see the note on its cell). In the
                 card it shows its box at rest on a touch screen, which has
                 no hover to reveal it. -->
            <input
              type="text"
              class="history-name-input"
              :value="row.name"
              @change="renameProcessed(row, $event.target.value)"
              :aria-label="'Namn för värdering ' + row.name"
            />
            <div class="row-menu">
              <AspButton
                variant="ghost"
                size="icon"
                class="row-menu-trigger"
                :aria-haspopup="'menu'"
                :aria-expanded="openMenuRowId === row.id"
                :aria-label="'Åtgärder för ' + row.name"
                @click.stop="toggleRowMenu(row.id)"
              >⋮</AspButton>
              <div
                v-if="openMenuRowId === row.id"
                class="row-menu-popover"
                role="menu"
                @click.stop
              >
                <!-- Held natives, as in the table row (#4513/#4515). -->
                <button type="button" role="menuitem" class="row-menu-item" @click="runRowAction(row, 'edit')">Redigera</button>
                <button type="button" role="menuitem" class="row-menu-item" @click="runRowAction(row, 'docx')">.docx</button>
                <button type="button" role="menuitem" class="row-menu-item" @click="runRowAction(row, 'pdf')">.pdf</button>
                <button type="button" role="menuitem" class="row-menu-item row-menu-item--danger" @click="runRowAction(row, 'delete')">Radera</button>
              </div>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <!-- 'Om verktyget' tab: human-readable render of the field-first
         strategy registry, bundled at build time from
         src/resources/valuationAbout.json (no runtime API call). One
         row per docx-template slot; each row lists the priority-
         ordered strategy chain that fills it as a short prose chain.
         The first strategy whose content-fingerprint guard fires on a
         given PDF wins; if none fires the field is left blank for
         manual entry during granskning. -->
    <div v-if="activeTab === 'about'" id="vs-panel-about" role="tabpanel" class="about-tab">
      <p class="about-intro">
        För varje fält i värdeutlåtandemallen visas, i prioritetsordning,
        hur verktyget försöker läsa fältet ur dina underlag. Varje försök
        är knutet till en viss typ av PDF (Fastighetsbyråns prosa-utlåtande,
        UC-tabell, HSB-lägenhetsförteckning eller Lantmäteriets fastighets-
        rapport) och tillämpas bara om PDF:en har det formatet. Första försök
        som lyckas vinner; om inget lyckas lämnas fältet tomt för manuell
        ifyllning i granskningssteget.
      </p>
      <p class="about-meta">
        <span>Senast uppdaterad: <strong>{{ aboutGeneratedAt || '—' }}</strong></span>
        <span v-if="aboutSchemaVersion != null" class="muted small">
          · Schemaversion {{ aboutSchemaVersion }}
        </span>
      </p>
      <dl class="about-fields">
        <div v-for="slot in aboutSlots" :key="slot.key" class="about-field">
          <dt>
            <span class="about-field-key">{{ slotLabel(slot.key) }}</span>
            <span v-if="slot.description" class="about-field-desc muted small">
              {{ slot.description }}
            </span>
          </dt>
          <dd>
            <ol class="about-chain">
              <li
                v-for="(st, idx) in slot.strategies"
                :key="st.name"
                class="about-chain-step"
              >
                <span class="about-chain-rank">{{ idx + 1 }}.</span>
                <span class="about-chain-text">{{ st.description || st.name }}</span>
              </li>
            </ol>
          </dd>
        </div>
      </dl>
    </div>
    </template>
  </div>
</template>

<script>
import { AspBadge, AspButton, AspCheckbox, AspDateInput, AspInput, AspModal, AspSegmented, AspSelect, AspTextarea } from '@aspirant/design-system';
import ApplicationHeader from '../../../components/applications/ApplicationHeader.vue';
import axios from 'axios';
import { statementFilename } from '@/components/valuation/statementFilename.js';
import { commanderErrorMessage } from '@/components/valuation/commanderErrorMessage.js';

import { overlayHistoryWatch } from '@/directives/overlayHistory.js';
import {
  hasBilderFranKund,
  withBilderFranKund,
  withoutBilderFranKund,
} from '@/components/valuation/bilderNote.js';

import ValuationStep from '@/components/ValuationStep.vue';
import ReadState from '@/components/ReadState.vue';
import { REFUSAL_WORDS_SV } from '@/components/readError.js';
import { ownsPersonalApp } from '@/views/member/apps.js';
import {
  findPriorValuations,
  formatAmount,
  formatPriorValue,
  renamedName,
} from '@/components/valuation/priorValuations.js';
// Build-time snapshot of the commander's field-first slot extractor
// registry. Regenerated by `scripts/regen-valuation-about.sh` against
// aspirant-commander's transparency.py — ships with the bundle so the
// About disclosure renders without a runtime API call.
import valuationAbout from '@/resources/valuationAbout.json';

const BLANK_REVIEW = () => ({
  objekt: '',
  objekt_short: '',
  adress: '',
  kommun: '',
  upplatelseform: 'Bostadsrätt',
  datavardering_date: '',
  fastighetsutdrag_date: '',
  lagenhetsforteckning_date: '',
  likviditet: 'normal',
  marknadsvarde_kr: '',
  intervall_kr: '',
  bilder_note: '',
  ort: '',
  datum: '',
  maklare_namn: '',
  maklare_titel: '',
  foretag: '',
});

// Every review-step key starts at 'not_found' (saknas/red); hydrateReview
// overrides per-key based on the source that won, and markManual flips a
// key to 'manual' (blue) on operator edit.
const BLANK_CONFIDENCE = () => ({
  objekt: 'not_found',
  objekt_short: 'not_found',
  adress: 'not_found',
  kommun: 'not_found',
  upplatelseform: 'not_found',
  datavardering_date: 'not_found',
  fastighetsutdrag_date: 'not_found',
  lagenhetsforteckning_date: 'not_found',
  likviditet: 'not_found',
  marknadsvarde_kr: 'not_found',
  intervall_kr: 'not_found',
  bilder_note: 'not_found',
  ort: 'not_found',
  datum: 'not_found',
  maklare_namn: 'not_found',
  maklare_titel: 'not_found',
  foretag: 'not_found',
});

export default {
  components: { ApplicationHeader, AspBadge, AspButton, AspCheckbox, AspDateInput, AspInput, AspModal, AspSegmented, AspSelect, AspTextarea, ReadState, ValuationStep },
  data() {
    return {
      ownsTool: ownsPersonalApp(
        'valuation-statement',
        localStorage.getItem('user_name'),
        localStorage.getItem('user_role')
      ),
      refusalWords: REFUSAL_WORDS_SV,
      step: 'upload',
      isDragging: false,
      uploadedFiles: [],
      uploadError: null,
      // #5972: per-file extraction status for the multi-file dispatch — each
      // file gets its own /extract request so the ~100s edge cuts one file, not
      // the batch. Maps f.name -> { state: 'processing'|'done'|'failed', reason }.
      fileStatus: {},
      // Files that failed while at least one other succeeded — surfaced on the
      // review step so a partial loss is named and the rest is not discarded.
      fileFailures: [],
      extractedDocs: [],
      // #6006: the "OBS! samintecknad" modal, opened once when an extraction
      // lands on review with a samintecknad document. The banner does not
      // depend on it.
      samintecknadModalOpen: false,
      reviewedFields: BLANK_REVIEW(),
      fieldConfidence: BLANK_CONFIDENCE(),
      saveOperatorDefaults: false,
      generateError: null,
      docxUrl: null,
      docxFilename: 'vardeutlatande.docx',
      pdfUrl: null,
      pdfFilename: 'vardeutlatande.pdf',
      statusPhase: 0,
      statusTimer: null,
      // #5915: the server's /decide answer when OCR is coming — {estimated_seconds,
      // documents,…}, or null on the digital path. Drives the scanning message +
      // estimate on the extracting step. `extractStart` anchors the countdown.
      ocrDecision: null,
      extractStart: 0,
      aboutSlots: valuationAbout.slots,
      aboutGeneratedAt: valuationAbout.generated_at || null,
      aboutSchemaVersion: valuationAbout.schema_version ?? null,
      // Tab state + persisted-iterations store ('Tidigare värderingar').
      activeTab: 'create',
      // AspSegmented members. `controls` names the tabpanel each one drives;
      // the panels are v-if'd, so only the selected member's reference is
      // live — the standard trade for not mounting three heavy panels.
      tabOptions: [
        { value: 'create', label: 'Skapa', controls: 'vs-panel-create' },
        { value: 'history', label: 'Tidigare värderingar', controls: 'vs-panel-history' },
        { value: 'about', label: 'Om verktyget', controls: 'vs-panel-about' },
      ],
      processedRows: [],
      processedLoading: false,
      processedError: null,
      // When the operator clicks Edit on a history row, the row's id is
      // captured here; doGenerate then PATCHes the same row instead of
      // POSTing a new one (edit-in-place per operator decision 2026-06-24).
      currentProcessedId: null,
      // The set of source PDF filenames carried into the current wizard
      // pass so we can persist them with the iteration. Hydrated by
      // doExtract and by editProcessed (from row.input_files).
      currentInputFiles: [],
      // #8419: the caller's own saved valuations, read when a review opens so
      // the review can say "you have valued this property before". Kept apart
      // from processedRows: this read is advisory and fails silently, while
      // the history tab reports its own load errors.
      priorValuationRows: [],
      // Tracks the row whose action menu is open in 'Tidigare värderingar'.
      // Null = no menu open. Outside-clicks close via _onDocClick.
      openMenuRowId: null,
      // #8465: below 640px the history renders as cards, not the table.
      narrow: false,
    };
  },
  mounted() {
    document.addEventListener('click', this._onDocClick);
    this.narrowQuery = window.matchMedia('(max-width: 640px)');
    this.narrow = this.narrowQuery.matches;
    this.onNarrowChange = (e) => {
      this.narrow = e.matches;
    };
    this.narrowQuery.addEventListener('change', this.onNarrowChange);
  },
  beforeUnmount() {
    this.stopStatusCycle();
    document.removeEventListener('click', this._onDocClick);
    if (this.narrowQuery) this.narrowQuery.removeEventListener('change', this.onNarrowChange);
  },
  computed: {
    mode() {
      return this.reviewedFields.upplatelseform === 'Friköpt' ? 'frikopt' : 'bostadsratt';
    },

    /** Ticked ⇔ the note carries "Bilder från kund har tagits i beaktning."
     *  (#8420) — derived, so a reopened valuation shows its own state. */
    bilderFranKund() {
      return hasBilderFranKund(this.reviewedFields.bilder_note);
    },

    // AspSelect takes `[{value,label}]` where the natives took <option> markup.
    // Value and label are the same string in both, as they were in the markup —
    // these values are written verbatim into the generated document, so a label
    // that diverged from its value would be a silent content change.
    upplatelseformOptions() {
      return ['Bostadsrätt', 'Friköpt', 'Tomträtt'].map(v => ({ value: v, label: v }));
    },
    likviditetOptions() {
      return ['god', 'normal', 'låg'].map(v => ({ value: v, label: v }));
    },

    /** Documents the extractor could not read a single value out of.
     *
     *  Prefers commander's own `outcome` (system_3 #5361), which distinguishes
     *  an uncovered layout from a strategy that matched and still missed. When
     *  the field is absent — an older commander than this client — fall back to
     *  counting filled value slots, so this surfaces either way rather than
     *  going quiet against a server that has not shipped yet.
     */
    unreadableDocs() {
      // Unreadable is "read not a single value", so key it on the filled count
      // directly — not on `outcome !== 'extracted'`. A `partial` (and an
      // OCR-recovered) document read SOME slots and missed others; calling it
      // unreadable prints "no values could be read" over a form that has three,
      // and pairs with the OCR banner into a contradiction on a scan OCR could
      // not crack (system_3 #5910, caught in the deployed behaviour). Zero
      // filled is the true unreadable set; `outcome` still steers the hint
      // below, and drives the fallback when no field detail is present.
      return (this.extractedDocs || []).filter(
        doc => this.filledValueCount(doc) === 0,
      );
    },

    /** True when every unreadable document is a scan or photograph
     *  (commander's `no_text` outcome — system_3 #5359-F1), never a mix.
     *
     *  `unrecognised` and `recognised_no_fields` mean "the report type may be
     *  wrong, or the layout isn't covered yet" — sending the file on can add
     *  a fingerprint. `no_text` means there is no text layer at all, so no
     *  fingerprint could ever match and "check the report type" is wrong
     *  advice for a problem that isn't about the report type. An older
     *  commander that never sends `outcome`, or any future outcome value
     *  this client doesn't recognise, falls through to the existing
     *  report-type caution rather than going quiet.
     */
    unreadableIsScan() {
      return (
        this.unreadableDocs.length > 0 &&
        this.unreadableDocs.every(doc => doc.outcome === 'no_text')
      );
    },

    /** True when every unreadable document is a re-printed vector PDF —
     *  commander's `no_text` sub-kind `reprinted_vector` (system_3 #5910).
     *
     *  A digital PDF (typically a UC report) re-printed through "Print to PDF"
     *  turns every glyph into drawn outlines, so the text layer is gone but the
     *  ORIGINAL file would extract cleanly. "It looks like a scan" is wrong
     *  advice here — the right answer is "upload the original". Only fires when
     *  every doc carries the field and matches; an absent sub-kind (an older
     *  commander than this client) or `raster_scan`/`unknown` falls through to
     *  the scan copy, never asserting the new advice against an unknown — the
     *  same discipline `unreadableIsScan` uses for unrecognised outcomes.
     */
    unreadableIsReprintedVector() {
      return (
        this.unreadableIsScan &&
        this.unreadableDocs.every(
          doc =>
            doc.diagnostics &&
            doc.diagnostics.no_text_subkind === 'reprinted_vector',
        )
      );
    },

    /** Documents whose values were RECOVERED by OCR — commander's
     *  `diagnostics.ocr_used` AND at least one value read (system_3 #5907/#5910).
     *
     *  `ocr_used` is set when OCR was ATTEMPTED, not when it succeeded, so it
     *  alone is the wrong predicate: a scan OCR cannot crack keeps `no_text`
     *  with `ocr_used=true` and zero filled, and gating on `ocr_used` alone put
     *  it in this list AND in `unreadableDocs` — "no values could be read" and
     *  "verify the OCR values" about the same file, the second inviting the
     *  user to check values that do not exist (caught in the deployed
     *  behaviour, #5910). The property the banner wants is "OCR recovered a
     *  value", so gate on the filled count. Mutually exclusive with
     *  `unreadableDocs` by construction: zero filled → unreadable only;
     *  filled > 0 with OCR → recovered only. An absent `ocr_used` yields false:
     *  no banner, today's behaviour.
     */
    /** Documents the commander flagged samintecknad (system_3 #6006): a mortgage
     *  row reading `Belastar även`, or the current owners' purchase `avser även
     *  annan fastighet`. Keyed on the stated flag, not re-derived here. An older
     *  commander without the field yields none: no warning, today's behaviour.
     */
    samintecknadDocs() {
      return (this.extractedDocs || []).filter(doc => doc.samintecknad === true);
    },

    /** The evidence as Swedish sentences, one per kind: the mortgage Nr grouped
     *  by the property they also encumber, then the current purchase dates. */
    samintecknadSummary() {
      const byProperty = new Map();
      const purchases = [];
      for (const doc of this.samintecknadDocs) {
        for (const ev of doc.samintecknad_evidence || []) {
          if (ev.section === 'inteckningar') {
            const key = ev.other_property || '';
            if (!byProperty.has(key)) byProperty.set(key, []);
            if (ev.row && !byProperty.get(key).includes(ev.row)) byProperty.get(key).push(ev.row);
          } else if (ev.section === 'agare' && ev.row && !purchases.includes(ev.row)) {
            purchases.push(ev.row);
          }
        }
      }
      const joinSv = items =>
        items.length > 1 ? `${items.slice(0, -1).join(', ')} och ${items[items.length - 1]}` : items.join('');
      const lines = [];
      for (const [property, rows] of byProperty) {
        const subject = rows.length
          ? `Inteckning nr ${joinSv(rows)} belastar`
          : 'En inteckning belastar';
        lines.push(property ? `${subject} även ${property}.` : `${subject} även en annan fastighet.`);
      }
      if (purchases.length) {
        lines.push(`Köpet från ${joinSv(purchases)} avser även en annan fastighet.`);
      }
      return lines;
    },

    /** The caller's earlier valuations of the property on the review form,
     *  newest first (system_3 #8419). Recomputed as Objekt is edited, so a
     *  corrected beteckning updates the warning; the row being edited is not
     *  an earlier valuation of itself. Informs only — nothing is blocked. */
    priorMatches() {
      return findPriorValuations(
        this.priorValuationRows,
        this.reviewedFields,
        this.currentProcessedId,
      );
    },

    /** The most recent three for the banner; the rest are counted. */
    priorMatchesShown() {
      return this.priorMatches.slice(0, 3);
    },

    /** The newest earlier value, for under Marknadsvärde; null hides it. */
    priorHint() {
      const m = this.priorMatches[0];
      return m ? `Senast: ${formatPriorValue(m)} (${m.date})` : null;
    },

    ocrRecoveredDocs() {
      return (this.extractedDocs || []).filter(
        doc =>
          doc.diagnostics &&
          doc.diagnostics.ocr_used === true &&
          this.filledValueCount(doc) > 0,
      );
    },

    /** Digital `partial` documents — read some values, missed an expected one,
     *  no OCR (system_3 #5912).
     *
     *  These left `unreadableDocs` when #5910 stopped calling a partial
     *  "unreadable", and they are not OCR so they get no verify-values banner
     *  either — so an expected field the extractor missed now looks like the
     *  document simply lacks it, the exact inference the review banner exists
     *  to block. This selects that case for its own copy. Disjoint from the
     *  other two banner sets by construction, so no document renders two of the
     *  three at once (the class of bug #5910 closed): `unreadableDocs` is zero
     *  filled, `ocrRecoveredDocs` is OCR + filled, this is non-OCR + filled +
     *  a missed expected slot. An absent `missed_expected_slots` (an older
     *  commander) yields false — no banner, today's behaviour.
     */
    incompleteDocs() {
      return (this.extractedDocs || []).filter(
        doc =>
          doc.diagnostics &&
          doc.diagnostics.ocr_used !== true &&
          Array.isArray(doc.diagnostics.missed_expected_slots) &&
          doc.diagnostics.missed_expected_slots.length > 0 &&
          this.filledValueCount(doc) > 0,
      );
    },

    /** The expected slots the incomplete documents missed, as human labels —
     *  named so the banner points the operator at which fields are the gap. */
    incompleteMissedLabels() {
      const keys = new Set();
      for (const doc of this.incompleteDocs) {
        for (const key of doc.diagnostics.missed_expected_slots || []) keys.add(key);
      }
      return [...keys].map(key => this.slotLabel(key)).join(', ');
    },

    extractingStatus() {
      // When the server told us OCR is coming (#5915), say so and estimate it,
      // rather than cycling generic phases through a ~24s silent wait. The
      // `statusPhase` read keeps this re-evaluating on the 1.8s tick so the
      // countdown advances; `extractStart` anchors the elapsed time.
      if (this.ocrDecision) {
        void this.statusPhase;
        const est = this.ocrDecision.estimated_seconds || 0;
        const elapsed = Math.max(0, Math.round((Date.now() - this.extractStart) / 1000));
        if (elapsed >= est) {
          // Honest overrun — still working, never "done" or "stalled".
          return `Skannar bilden — det tar längre tid än väntat (${elapsed} s)…`;
        }
        return `Ingen läsbar text i filen — skannar bilden (OCR), ca ${est - elapsed} s kvar…`;
      }
      const phases = [
        'Läser PDF-filer…',
        'Klassificerar dokument…',
        'Extraherar värden…',
        'Bearbetar fält…',
      ];
      return phases[this.statusPhase % phases.length];
    },

    generatingStatus() {
      const phases = [
        'Förbereder mall…',
        'Bygger underlag…',
        'Genererar diagram…',
        'Skapar PDF…',
      ];
      return phases[this.statusPhase % phases.length];
    },
  },
  watch: {
    // Back closes the samintecknad modal rather than leaving the page (#4172).
    samintecknadModalOpen: overlayHistoryWatch('closeSamintecknadModal'),
  },
  methods: {
    closeSamintecknadModal() {
      this.samintecknadModalOpen = false;
    },

    formatAmount,
    formatPriorValue,
    renamedName,

    /** Read the caller's whole history for the "valued before" warning
     *  (#8419), page by page — the list caps a page at 500. Advisory: any
     *  failure keeps the previous rows (none, at first) and shows nothing. */
    async loadPriorValuations() {
      const PAGE = 500;
      const rows = [];
      try {
        for (let page = 0; page < 20; page += 1) {
          const resp = await axios.get(
            '/api/commander/valuation-statement/processed',
            { params: { limit: PAGE, offset: rows.length } },
          );
          const items = resp.data?.items || [];
          rows.push(...items);
          if (items.length < PAGE || rows.length >= (resp.data?.total ?? 0)) break;
        }
        this.priorValuationRows = rows;
      } catch (_) {
        /* advisory — no warning rather than a failed review */
      }
    },

    /** Value fields the extractor filled — the shared predicate behind
     *  `unreadableDocs` (zero of these) and `ocrRecoveredDocs` (some of these),
     *  which is what makes those two mutually exclusive (system_3 #5910). The
     *  two semantic primitives carry classifier state, not an operator-typed
     *  value, so they never count as "read a value".
     */
    filledValueCount(doc) {
      const SEMANTIC_PRIMITIVES = ['source_class', 'property_shape'];
      return (doc.fields || []).filter(
        f => f.confidence !== 'not_found' && !SEMANTIC_PRIMITIVES.includes(f.key),
      ).length;
    },

    formatBytes(n) {
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      return `${(n / 1024 / 1024).toFixed(1)} MB`;
    },

    slotLabel(key) {
      // Render the docx-template slot key as the human label the operator
      // sees during review, not the snake_case identifier. The keys are
      // fixed (commander's field_extractor.SLOTS); a missing entry falls
      // back to the key so a new slot still surfaces, just unlabelled.
      const labels = {
        objekt: 'Objekt',
        objekt_short: 'Objekt (kort form)',
        adress: 'Adress',
        kommun: 'Kommun',
        upplatelseform: 'Upplåtelseform',
        marknadsvarde_kr: 'Marknadsvärde',
        intervall_kr: 'Osäkerhetsintervall',
        document_date: 'Dokumentdatum',
        source_class: 'Underlagstyp',
        property_shape: 'Objektstyp',
      };
      return labels[key] || key;
    },

    provenanceSourceClass(doc) {
      const f = (doc.fields || []).find(x => x.key === 'source_class');
      return f ? f.value : null;
    },

    onDropzoneClick() {
      // Only open the picker when the dropzone is empty; once files are
      // listed, the per-file rows handle their own clicks (remove, etc.)
      // and the "Lägg till fler" button is the explicit add-more affordance.
      if (!this.uploadedFiles.length) this.$refs.fileInput.click();
    },
    onFilesPicked(e) {
      this.appendFiles(Array.from(e.target.files || []));
      // Reset the input so picking the same file again still fires @change.
      e.target.value = '';
    },
    onDrop(e) {
      this.isDragging = false;
      this.appendFiles(Array.from(e.dataTransfer.files || []));
    },
    removeFile(idx) {
      const next = this.uploadedFiles.slice();
      next.splice(idx, 1);
      this.uploadedFiles = next;
      if (!next.length) this.uploadError = null;
    },
    appendFiles(files) {
      const pdfs = files.filter(
        f => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      if (pdfs.length !== files.length) {
        this.uploadError = 'Endast PDF-filer accepteras.';
      } else {
        this.uploadError = null;
      }
      const byName = new Map(this.uploadedFiles.map(f => [f.name, f]));
      for (const f of pdfs) byName.set(f.name, f);
      this.uploadedFiles = Array.from(byName.values());
    },

    startStatusCycle() {
      this.statusPhase = 0;
      if (this.statusTimer) clearInterval(this.statusTimer);
      this.statusTimer = setInterval(() => {
        this.statusPhase += 1;
      }, 1800);
    },
    stopStatusCycle() {
      if (this.statusTimer) {
        clearInterval(this.statusTimer);
        this.statusTimer = null;
      }
      this.statusPhase = 0;
    },

    /** #5979: run one file's extraction as an async job — submit, then poll — so
     *  a single file that alone exceeds the ~100s Cloudflare edge (#5969) still
     *  completes: no single HTTP request outlives the edge, only the background
     *  job does. Returns a `{ data: { documents, operator_defaults } }` shape so
     *  the per-file map body is otherwise unchanged. Throws axios-shaped errors
     *  the caller's catch already handles: a `failed` job as a rejection (422 +
     *  the job's error), a poll that never terminates as a timeout (504).
     *
     *  Graceful fallback (#5920 pattern): if the server has no async route yet
     *  (extract-async 404s), fall back to the synchronous /extract so the feature
     *  is never dark against an older server. */
    async _extractViaJob(form) {
      let jobId;
      try {
        const submit = await axios.post(
          '/api/commander/valuation-statement/extract-async',
          form,
        );
        jobId = submit.data && submit.data.job_id;
      } catch (err) {
        if (err.response?.status === 404) {
          return await axios.post(
            '/api/commander/valuation-statement/extract',
            form,
          );
        }
        throw err; // 401 / other → the caller's catch handles it
      }
      if (!jobId) {
        throw { response: { status: 502, data: { error: { message: 'inget jobb-id från servern' } } } };
      }
      // Each poll is its own short request, safely under the edge; the extraction
      // may take far longer than any single request could. Cap generously.
      const deadline = Date.now() + 5 * 60 * 1000;
      while (Date.now() < deadline) {
        let job = null;
        try {
          job = (await axios.get(`/api/commander/valuation-statement/jobs/${jobId}`)).data;
        } catch (err) {
          if (err.response?.status === 401) throw err; // session gone → login
          // A transient poll error: keep trying until the deadline.
        }
        if (job) {
          if (job.status === 'done') {
            return { data: job.result || { documents: [], operator_defaults: {} } };
          }
          if (job.status === 'failed') {
            throw { response: { status: 422, data: { error: { message: job.error || 'extraheringen misslyckades' } } } };
          }
        }
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      throw { response: { status: 504, data: { error: { message: 'extraheringen tog för lång tid – försök igen' } } } };
    },

    async doExtract() {
      this.step = 'extracting';
      this.ocrDecision = null;
      this.extractStart = Date.now();
      this.startStatusCycle();
      // Capture the filenames so the persisted iteration carries the
      // operator's actual source list (separate from extractedDocs, which
      // commander rewrites with parsed structure).
      this.currentInputFiles = this.uploadedFiles.map(f => f.name);
      // A fresh extract is a new iteration — drop any prior history-row
      // binding so doGenerate POSTs rather than PATCHes.
      this.currentProcessedId = null;
      // #8419: read the history alongside the extraction, so the review can
      // warn on arrival. Not awaited — it never holds up the values.
      this.loadPriorValuations();
      // #5915: ask the server what is coming before the blocking extract. It
      // knows within ~1.4s whether OCR is required, the sub-kind and the page
      // count — everything to say "scanning, about N seconds". Advisory: any
      // failure (older commander, network) just keeps the generic phases and
      // proceeds to extract, so this never blocks getting the values.
      try {
        const dform = new FormData();
        for (const f of this.uploadedFiles) dform.append('files', f, f.name);
        const dresp = await axios.post(
          '/api/commander/valuation-statement/decide',
          dform,
        );
        if (dresp.data && dresp.data.any_ocr_required) {
          this.ocrDecision = dresp.data;
          // Anchor the countdown at the OCR start, not including the decide read.
          this.extractStart = Date.now();
        }
      } catch (e) {
        this.ocrDecision = null;
      }
      // #5972: dispatch ONE /extract request PER FILE. A single combined request
      // had to outlive the SUM of every file's extraction, and the ~100s
      // Cloudflare edge (#5969/#5971) cut it at ~128s — the server finished at
      // ~153s but the answer never arrived and the member's work was discarded.
      // Separate requests give each file the full edge budget; results merge
      // client-side exactly as before (extraction is already per-document and
      // hydrateReview merges by source_class, #5947). A per-file failure names
      // that file and is isolated — the other files' results are kept.
      const statuses = {};
      for (const f of this.uploadedFiles) statuses[f.name] = { state: 'processing', reason: null };
      this.fileStatus = statuses;
      this.fileFailures = [];

      let sessionGone = false;
      let operatorDefaults = {};
      const results = await Promise.all(
        this.uploadedFiles.map(async (f) => {
          const form = new FormData();
          form.append('files', f, f.name);
          try {
            // #5979: submit an async job and poll, so a single file that alone
            // exceeds the ~100s edge still completes (per-file dispatch only
            // splits the batch). Falls back to sync /extract on an older server.
            const resp = await this._extractViaJob(form);
            this.fileStatus[f.name] = { state: 'done', reason: null };
            // Every file's response embeds the same operator defaults; the last
            // one wins (they are identical).
            if (resp.data && resp.data.operator_defaults) {
              operatorDefaults = resp.data.operator_defaults;
            }
            return (resp.data && resp.data.documents) || [];
          } catch (err) {
            if (err.response?.status === 401) {
              // Session gone (#5925), not a slow server. No file can succeed
              // without a session, so abandon the whole pass and route to login.
              sessionGone = true;
              return [];
            }
            const status = err.response?.status;
            const serverMsg = err.response?.data?.error?.message;
            // Distinguish a timeout / no-response (the request outlived a
            // ceiling: commander 504, the ~100s Cloudflare edge 524 whose body
            // is HTML with no error envelope, or a dropped connection with no
            // response at all) from a structured server rejection. The old code
            // collapsed all of these into "Servern svarade inte" (#5969).
            const isTimeout = status == null || status === 504 || status === 524;
            const reason = isTimeout
              ? (serverMsg ||
                 'tog för lång tid att läsa – skannade PDF:er kan ta upp till en minut, försök igen')
              : (serverMsg || 'avvisades av servern');
            this.fileStatus[f.name] = {
              state: 'failed',
              reason,
              kind: isTimeout ? 'timeout' : 'rejected',
            };
            return [];
          }
        }),
      );

      this.stopStatusCycle();
      this.ocrDecision = null;

      if (sessionGone) {
        // The 401 interceptor already cleared the cached identity; carry the
        // return path and an expired flag so login names the cause.
        this.$router.push({
          path: '/login',
          query: { redirect: this.$route.fullPath, expired: '1' },
        });
        return;
      }

      const docs = results.flat();
      const failed = this.uploadedFiles.filter(
        f => this.fileStatus[f.name]?.state === 'failed',
      );

      if (docs.length) {
        // At least one file extracted: proceed to review with what we have,
        // merged as before, and name any file that failed so its loss is visible
        // and the succeeded files' work is NOT discarded (#5969 acceptance).
        this.extractedDocs = docs;
        this.fileFailures = failed.map(f => ({
          name: f.name,
          reason: this.fileStatus[f.name].reason,
        }));
        this.hydrateReview(this.extractedDocs, operatorDefaults);
        this.step = 'review';
        this.samintecknadModalOpen = this.samintecknadDocs.length > 0;
      } else {
        // Every file failed: back to the upload step. Preserve the #5919 UX
        // distinction — a pure-timeout failure names slowness and invites a
        // retry (NOT "Misslyckades att extrahera", which reads as "refused"),
        // while any real rejection keeps the generic failure framing. Either
        // way each file is named, never a bare "Servern svarade inte" (#5969).
        const allTimeouts = failed.every(f => this.fileStatus[f.name].kind === 'timeout');
        if (allTimeouts) {
          this.uploadError = failed.length === 1
            ? `${failed[0].name}: ${this.fileStatus[failed[0].name].reason}`
            : 'Underlagen tog för lång tid att läsa: ' +
              failed.map(f => f.name).join(', ') +
              '. Skannade PDF:er kan ta upp till en minut — försök igen.';
        } else {
          this.uploadError =
            'Misslyckades att extrahera: ' +
            failed.map(f => `${f.name} (${this.fileStatus[f.name].reason})`).join('; ');
        }
        this.step = 'upload';
      }
    },

    async startManualEntry() {
      // A second entrance to the review form for a user with no readable
      // document — or none at all: skip extraction entirely and open the review
      // with every extracted slot empty and 'not_found', so a hand-typed value
      // is marked manual on input exactly as an edited extracted one is, and a
      // figure is never rendered as though a document produced it (system_3
      // #5914). No file and no extract call — the only round-trip is the
      // operator-defaults read, which `/extract` embeds too, so manual entry
      // still carries the operator's own defaults ("no source document", not
      // "no defaults").
      this.uploadError = '';
      this.extractedDocs = [];
      this.samintecknadModalOpen = false;
      this.fileFailures = [];
      this.currentInputFiles = [];
      this.currentProcessedId = null;
      this.loadPriorValuations();
      let operatorDefaults = {};
      try {
        const resp = await axios.get(
          '/api/commander/valuation-statement/operator-defaults',
        );
        operatorDefaults = resp.data || {};
      } catch (err) {
        // Defaults are a convenience; manual entry must still open without them.
        operatorDefaults = {};
      }
      this.hydrateReview([], operatorDefaults);
      this.step = 'review';
    },

    hydrateReview(docs, operatorDefaults) {
      const review = BLANK_REVIEW();
      const conf = BLANK_CONFIDENCE();
      // The field-first extractor (#1113) runs every slot's strategy chain
      // on every PDF and surfaces the result as one entry in `fields[]`.
      // Each PDF carries its own `source_class` slot value identifying
      // which docx date row it feeds (datavardering / lagenhetsforteckning
      // / fastighetsutdrag); the renderer routes per-source dates by that
      // value and resolves shared slots by source priority.
      const indexed = docs.map(d => {
        const byKey = {};
        for (const f of (d.fields || [])) byKey[f.key] = f;
        return { sourceClass: byKey.source_class?.value || null, byKey };
      });
      // A class can have more than one document (e.g. a prose BR
      // värdeutlåtande and a UC-BR bostadsvärdering both classify as
      // 'datavardering') — keep every document of a class, not just the
      // first, or a second document's fields are as invisible to the merge
      // as an unclassified document's were before #5947 (#7730).
      const dvs = indexed.filter(x => x.sourceClass === 'datavardering');
      const lghs = indexed.filter(x => x.sourceClass === 'lagenhetsforteckning');
      const fus = indexed.filter(x => x.sourceClass === 'fastighetsutdrag');

      // Documents whose overall layout classified to none of the three
      // sources above (source_class null or an unrecognised value) match
      // none of dv/lgh/fu and would otherwise be consulted by no slot at
      // all. Their identity fields (objekt etc.) still resolve — the objekt
      // strategy chain runs independently of source_class — so keep them as
      // a lowest-priority fallback for the identity slots rather than
      // silently dropping a value the user did upload (#5947).
      const CLASSIFIED_SOURCES = new Set([
        'datavardering',
        'lagenhetsforteckning',
        'fastighetsutdrag',
      ]);
      const unclassified = indexed.filter(x => !CLASSIFIED_SOURCES.has(x.sourceClass));

      // Walk an ordered list of (doc, fieldKey) pairs and return the first
      // non-null value alongside the source's confidence bucket; 'not_found'
      // when no source had a value.
      const pickWinner = (...candidates) => {
        for (const [doc, key] of candidates) {
          if (!doc) continue;
          const f = doc.byKey[key];
          if (f && f.value) return { value: f.value, confidence: f.confidence || 'not_found' };
        }
        return { value: null, confidence: 'not_found' };
      };

      // BR vs Friköpt — pick the first non-null property_shape across docs.
      const shape = indexed.map(d => d.byKey.property_shape?.value).find(v => v) || null;
      if (shape === 'bostadsratt') {
        review.upplatelseform = 'Bostadsrätt';
        conf.upplatelseform = 'confident';
      } else if (shape === 'fastighet') {
        review.upplatelseform = 'Friköpt';
        conf.upplatelseform = 'confident';
      } else {
        // No detection signal — leave operator to pick.
        conf.upplatelseform = 'manual';
      }

      // Identifier slots — prefer the appraisal (datavardering), then the
      // lägenhetsförteckning (HSB carries an explicit förening identifier),
      // then the fastighetsutdrag, then any unclassified document last.
      // Within a class, earlier documents (response order) win over later
      // ones for the same field — same first-non-empty policy as across
      // classes, just not stopping at the first document of a class (#7730).
      for (const key of ['objekt', 'objekt_short', 'adress', 'kommun']) {
        const w = pickWinner(
          ...dvs.map(d => [d, key]),
          ...lghs.map(d => [d, key]),
          ...fus.map(d => [d, key]),
          ...unclassified.map(u => [u, key]),
        );
        review[key] = w.value || '';
        conf[key] = w.value ? w.confidence : 'not_found';
      }

      // Appraisal-only slots — only the datavardering chain produces these.
      for (const key of ['marknadsvarde_kr', 'intervall_kr']) {
        const w = pickWinner(...dvs.map(d => [d, key]));
        review[key] = w.value || '';
        conf[key] = w.value ? w.confidence : 'not_found';
      }

      // Per-source dates — each row's value is the `document_date` of the
      // first document of that source_class with one; absent sources (or a
      // same-class pair with no date on any of them) leave the row empty
      // and 'not_found' (saknas/red).
      const pickDate = (classDocs) => pickWinner(...classDocs.map(d => [d, 'document_date']));
      const dvDate = pickDate(dvs);
      review.datavardering_date = dvDate.value || '';
      conf.datavardering_date = dvDate.value ? dvDate.confidence : 'not_found';
      const lghDate = pickDate(lghs);
      review.lagenhetsforteckning_date = lghDate.value || '';
      conf.lagenhetsforteckning_date = lghDate.value ? lghDate.confidence : 'not_found';
      const fuDate = pickDate(fus);
      review.fastighetsutdrag_date = fuDate.value || '';
      conf.fastighetsutdrag_date = fuDate.value ? fuDate.confidence : 'not_found';

      // Operator-defaulted slots are 'manual' when populated (operator's own
      // choice carried over) and 'not_found' when blank.
      review.likviditet = operatorDefaults.likviditet || 'normal';
      conf.likviditet = 'manual';
      review.maklare_namn = operatorDefaults.maklare_namn || '';
      conf.maklare_namn = operatorDefaults.maklare_namn ? 'manual' : 'not_found';
      review.maklare_titel = operatorDefaults.maklare_titel || '';
      conf.maklare_titel = operatorDefaults.maklare_titel ? 'manual' : 'not_found';
      review.foretag = operatorDefaults.foretag || '';
      conf.foretag = operatorDefaults.foretag ? 'manual' : 'not_found';
      review.ort = operatorDefaults.ort || '';
      conf.ort = operatorDefaults.ort ? 'manual' : 'not_found';

      // The date field (AspDateInput) expects ISO YYYY-MM-DD. The backend renders it
      // as Swedish DD/M/YYYY in the [Datum] footer slot.
      review.datum = new Date().toLocaleDateString('sv-SE'); // sv-SE locale yields YYYY-MM-DD
      conf.datum = 'manual';

      // bilder_note stays blank → 'not_found' (saknas) until the operator
      // types, at which point markManual flips it to 'manual'.

      this.reviewedFields = review;
      this.fieldConfidence = conf;
    },

    markManual(key) {
      if (this.fieldConfidence[key] !== 'manual') {
        this.fieldConfidence = { ...this.fieldConfidence, [key]: 'manual' };
      }
    },

    setBilderFranKund(checked) {
      const note = this.reviewedFields.bilder_note;
      this.reviewedFields = {
        ...this.reviewedFields,
        bilder_note: checked ? withBilderFranKund(note) : withoutBilderFranKund(note),
      };
      this.markManual('bilder_note');
    },

    onAmountInput(key, event) {
      // Mark the field as operator-edited (drops the source-extraction
      // confidence tint, paints the input blue), then reformat the typed
      // digits into Swedish space-as-thousands-separator form so 500 000
      // and 5 000 000 stay visually distinct mid-entry. Non-digit input
      // (e.g. an operator pasting '~3M') passes through untouched.
      this.markManual(key);
      const input = event && event.target;
      // Read the raw text from the DOM, not from `this.reviewedFields[key]`.
      // The old read worked because a native <input>'s v-model writes BEFORE a
      // sibling @input handler runs. AspInput binds $attrs — this handler —
      // ahead of its own internal @input, so the model would still hold the
      // PREVIOUS keystroke here and the grouping would lag by one character.
      // event.target.value is current under either ordering.
      const raw = input ? String(input.value ?? '') : String(this.reviewedFields[key] ?? '');
      const digits = raw.replace(/\s/g, '');
      if (!/^\d*$/.test(digits) || digits === '') return;

      const formatted = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
      if (formatted === raw) return;

      // Compute caret offset measured from the END of the string so the
      // cursor stays in the same logical position when spaces are inserted
      // mid-stream (typing '500000' → '500 000' shouldn't jump the caret
      // backward by the number of newly-inserted spaces).
      const distFromEnd = input ? raw.length - (input.selectionStart ?? raw.length) : 0;

      this.reviewedFields = { ...this.reviewedFields, [key]: formatted };
      // Write the grouped value back to the element too, so that AspInput's own
      // @input — which fires after this one and emits event.target.value —
      // carries the formatted string rather than overwriting it with the raw
      // digits. On the native path this is a harmless no-op re-assignment.
      if (input) input.value = formatted;

      if (input) {
        this.$nextTick(() => {
          const newPos = Math.max(0, formatted.length - distFromEnd);
          try { input.setSelectionRange(newPos, newPos); } catch (_) { /* some input types reject */ }
        });
      }
    },

    confClass(key) {
      const c = this.fieldConfidence[key] || 'not_found';
      // 'not_found' (backend) → 'not-found' (CSS-friendly class)
      return c.replace('_', '-');
    },

    async doGenerate() {
      this.step = 'generating';
      this.startStatusCycle();
      this.generateError = null;
      const body = { ...this.reviewedFields, mode: this.mode };
      try {
        // Fetch BOTH formats so the Done step can offer .docx and .pdf
        // side-by-side. DOCX is authoritative and always succeeds; PDF
        // depends on LibreOffice and may 503 — when it does, we still
        // ship the .docx flow and the Done step hides the PDF button.
        const [docxResp, pdfResp] = await Promise.all([
          axios.post(
            '/api/commander/valuation-statement/generate',
            body,
            { responseType: 'blob' }
          ),
          axios
            .post(
              '/api/commander/valuation-statement/generate?format=pdf',
              body,
              { responseType: 'blob' }
            )
            .catch(err => {
              if (err.response?.status === 503) return null;
              throw err;
            }),
        ]);

        // #8421: named after the property, not the server's timestamped name.
        this.docxFilename = statementFilename(body, 'docx');
        this.docxUrl = URL.createObjectURL(docxResp.data);

        if (pdfResp) {
          this.pdfFilename = statementFilename(body, 'pdf');
          this.pdfUrl = URL.createObjectURL(pdfResp.data);
        }

        if (this.saveOperatorDefaults) {
          await axios.put('/api/commander/valuation-statement/operator-defaults', {
            ort: this.reviewedFields.ort || null,
            maklare_namn: this.reviewedFields.maklare_namn || null,
            maklare_titel: this.reviewedFields.maklare_titel || null,
            foretag: this.reviewedFields.foretag || null,
            likviditet: this.reviewedFields.likviditet || 'normal',
          }).catch(() => { /* non-fatal */ });
        }

        // Persist (or update) the processed-valuations row. Non-fatal:
        // a 500 here must not block the docx the operator already has.
        await this.persistIteration(body).catch(err => {
          // eslint-disable-next-line no-console
          console.warn('Could not persist iteration to history store:', err);
        });

        this.step = 'done';
      } catch (err) {
        // The API's own message when it sent one, page prose otherwise. The
        // old default was err.message, so a network blip printed axios's
        // English into a page that is otherwise entirely Swedish (#5304).
        const msg = await commanderErrorMessage(err, 'Servern svarade inte. Försök igen.');
        this.generateError = 'Misslyckades att generera: ' + msg;
        this.step = 'review';
      } finally {
        this.stopStatusCycle();
      }
    },

    resetFlow() {
      if (this.docxUrl) URL.revokeObjectURL(this.docxUrl);
      if (this.pdfUrl) URL.revokeObjectURL(this.pdfUrl);
      this.stopStatusCycle();
      this.step = 'upload';
      this.uploadedFiles = [];
      this.extractedDocs = [];
      this.reviewedFields = BLANK_REVIEW();
      this.fieldConfidence = BLANK_CONFIDENCE();
      this.uploadError = null;
      this.generateError = null;
      this.docxUrl = null;
      this.pdfUrl = null;
      this.currentProcessedId = null;
      this.currentInputFiles = [];
    },

    // ---------- 'Tidigare värderingar' tab ----------

    async persistIteration(generateBody) {
      // Build the extracted/final value pair: `extracted` is the original
      // hydrateReview output (last-known snapshot of the source PDFs),
      // `final` is what the operator actually shipped. Divergence flips
      // was_manually_edited server-side.
      const extracted = this.extractedSnapshot();
      const final = { ...this.reviewedFields, mode: generateBody.mode };
      const payload = {
        input_files: this.currentInputFiles,
        extracted_values: extracted,
        final_values: final,
      };
      if (this.currentProcessedId) {
        const resp = await axios.patch(
          `/api/commander/valuation-statement/processed/${this.currentProcessedId}`,
          { final_values: final },
        );
        return resp.data;
      }
      const resp = await axios.post(
        '/api/commander/valuation-statement/processed',
        payload,
      );
      // Capture the new id so a subsequent re-Generera on the same review
      // session updates the same row rather than minting a duplicate.
      if (resp.data?.id) this.currentProcessedId = resp.data.id;
      return resp.data;
    },

    extractedSnapshot() {
      // Mirror hydrateReview's output: walk extractedDocs once and emit a
      // flat slot map. Keeps `extracted_values` independent of any
      // operator edits performed in the review step.
      const snap = {};
      for (const doc of (this.extractedDocs || [])) {
        for (const f of (doc.fields || [])) {
          if (f.value != null && snap[f.key] == null) snap[f.key] = f.value;
        }
      }
      return snap;
    },

    // One handler for the strip: 'history' keeps the load-on-open side
    // effect the old per-button @click carried, the other two just switch.
    selectTab(tab) {
      if (tab === 'history') {
        this.onOpenHistoryTab();
        return;
      }
      this.activeTab = tab;
    },

    onOpenHistoryTab() {
      this.activeTab = 'history';
      this.loadProcessed();
    },

    async loadProcessed() {
      this.processedLoading = true;
      this.processedError = null;
      try {
        const resp = await axios.get(
          '/api/commander/valuation-statement/processed',
          { params: { limit: 500, offset: 0 } },
        );
        this.processedRows = resp.data?.items || [];
      } catch (err) {
        this.processedError =
          'Kunde inte ladda listan: ' +
          (await commanderErrorMessage(err, 'Servern svarade inte. Försök igen.'));
      } finally {
        this.processedLoading = false;
      }
    },

    rowPreview(row, key) {
      const v = (row.final_values && row.final_values[key]) ??
                (row.extracted_values && row.extracted_values[key]);
      return v == null ? '' : String(v);
    },

    formatRowDate(iso) {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' });
    },

    async renameProcessed(row, newName) {
      if (!newName || newName === row.name) return;
      try {
        const resp = await axios.patch(
          `/api/commander/valuation-statement/processed/${row.id}`,
          { name: newName },
        );
        // Mutate the row in place so the table re-renders without a full reload.
        Object.assign(row, resp.data);
      } catch (err) {
        this.processedError =
          'Kunde inte byta namn: ' +
          (await commanderErrorMessage(err, 'Servern svarade inte. Försök igen.'));
      }
    },

    toggleRowMenu(rowId) {
      this.openMenuRowId = this.openMenuRowId === rowId ? null : rowId;
    },

    runRowAction(row, action) {
      this.openMenuRowId = null;
      if (action === 'edit') this.editProcessed(row);
      else if (action === 'docx') this.downloadDocxFor(row);
      else if (action === 'pdf') this.downloadPdfFor(row);
      else if (action === 'delete') this.confirmDeleteProcessed(row);
    },

    _onDocClick() {
      // Outside-click closes any open row menu. The trigger and popover
      // both stop propagation, so this only fires for clicks elsewhere.
      if (this.openMenuRowId !== null) this.openMenuRowId = null;
    },

    editProcessed(row) {
      // Reopen the wizard at the review step with this row's final_values
      // pre-loaded. PATCH (not POST) on subsequent Generera, since
      // currentProcessedId is set.
      this.currentProcessedId = row.id;
      this.currentInputFiles = Array.isArray(row.input_files) ? [...row.input_files] : [];
      // The history tab has just loaded its page; use it at once, and read the
      // whole history behind it.
      this.priorValuationRows = this.processedRows.slice();
      this.loadPriorValuations();
      const blank = BLANK_REVIEW();
      this.reviewedFields = { ...blank, ...(row.final_values || {}) };
      // Mark every populated key as 'manual' so the operator sees they're
      // editing previously-committed values, not a fresh extract.
      const conf = BLANK_CONFIDENCE();
      for (const k of Object.keys(conf)) {
        if (this.reviewedFields[k]) conf[k] = 'manual';
      }
      this.fieldConfidence = conf;
      // The original extractedDocs aren't persisted as PDFs; leave the
      // shim empty so doGenerate's mode toggle still evaluates cleanly
      // against the operator-supplied reviewedFields.
      this.extractedDocs = [];
      this.step = 'review';
      this.activeTab = 'create';
    },

    async confirmDeleteProcessed(row) {
      const ok = window.confirm(
        `Radera "${row.name}"? Detta går inte att ångra.`,
      );
      if (!ok) return;
      try {
        await axios.delete(
          `/api/commander/valuation-statement/processed/${row.id}`,
        );
        this.processedRows = this.processedRows.filter(r => r.id !== row.id);
      } catch (err) {
        this.processedError =
          'Kunde inte radera: ' +
          (await commanderErrorMessage(err, 'Servern svarade inte. Försök igen.'));
      }
    },

    async downloadDocxFor(row) {
      await this.regenerateFor(row, 'docx');
    },

    async downloadPdfFor(row) {
      await this.regenerateFor(row, 'pdf');
    },

    async regenerateFor(row, format) {
      // Re-run /generate with this row's final_values; the docx/pdf is
      // produced on demand so we don't have to store blobs. Streams the
      // response into a temporary <a> click for browser-native download.
      const body = { ...row.final_values };
      try {
        const url = format === 'pdf'
          ? '/api/commander/valuation-statement/generate?format=pdf'
          : '/api/commander/valuation-statement/generate';
        const resp = await axios.post(url, body, { responseType: 'blob' });
        // #8421: the same property name the create flow gave it.
        const filename = statementFilename(row.final_values, format);
        const blobUrl = URL.createObjectURL(resp.data);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        // Schedule revoke after the click handler has run.
        setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
      } catch (err) {
        const msg = err.response?.status === 503
          ? 'PDF-konvertering inte tillgänglig på servern just nu.'
          : await commanderErrorMessage(err, 'Servern svarade inte. Försök igen.');
        this.processedError = 'Kunde inte ladda ner: ' + msg;
      }
    },

    exportCsv() {
      // Native browser download via a temporary anchor. We set an explicit
      // `download` attribute so the saved filename is meaningful even if
      // the server's Content-Disposition gets stripped by an intermediate
      // proxy or a test harness; the server returns a timestamped name on
      // its own when the attribute is empty, but the client-side fallback
      // wins on browsers that don't honour Content-Disposition for same-
      // origin downloads.
      const stamp = new Date().toISOString().slice(0, 10);
      const a = document.createElement('a');
      a.href = '/api/commander/valuation-statement/processed/export.csv';
      a.download = `processed_valuations_${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    },
  },
};
</script>

<style scoped>
/* #8423: as a flex item a tab panel could not shrink below its content
   (`min-width: auto`): a 384px provenance row made the review card 451px on a
   390px phone, back when the view centred its children and sized each panel
   to fit. A definite width — the view's own — plus `min-width: 0` holds it
   there, so wide content has to fit or scroll in its own island. (`min-width:
   0` alone is not enough in WebKit: the fit-content size still counts a scroll
   island's table.) */
.valuation-view > [role="tabpanel"] { width: 100%; min-width: 0; }

/* The gutter is the shell's (.page, #9501, §3.121): no padding, no 100vh, no
   centring. The 900px cap is the reading width, held at the gutter (§3.114). */
.valuation-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 900px;
  margin: 0;
  color: var(--text-on-light);
}

.page-subtitle {
  color: var(--text-muted);
  font-weight: normal;
  margin-bottom: var(--space-xl);
}

/* Step chrome (background, border, padding, full-width, content
 * alignment) lives on the canonical <ValuationStep> wrapper component
 * — keep it there so a new step added to the wizard can never drift
 * into a one-off layout the way the Done step did pre-refactor. */

.step-actions--centered {
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: var(--space-md);
  margin-top: var(--space-lg);
}

.muted { color: var(--text-muted); }
.small { font-size: var(--text-xs); }
.error-text { color: var(--feedback-error); font-size: var(--text-sm); margin: var(--space-sm) 0; }

/* Not an error — the request succeeded and the wizard works. It is a caution:
   the form below is blank because nothing was recognised, and the operator
   needs to know that before typing 18 fields (#5362). */
.extract-warning {
  display: flex;
  align-items: flex-start;
  gap: var(--space-sm);
  padding: var(--space-md);
  margin: 0 0 var(--space-md);
  border: 1px solid var(--feedback-warning, var(--border-card));
  border-radius: var(--radius-md);
  background: var(--surface-card-inner, transparent);
  text-align: left;
}

/* The filename is a single unbreakable token and this is a flex row, whose
   items refuse to shrink below their content by default (min-width: auto).
   Without both of these the block widened the whole review step past a 390px
   viewport and pushed it off-centre — measured 460px of document against a
   390px window (#5362). */
/* #8423: the badge stacks above the text when the banner cannot give the text
   14rem beside it — decided by the banner's own width, not the viewport, so
   every banner behaves the same in a narrow card. Wrapped, the text starts at
   the banner's padding edge, the badge's edge; `gap` spaces both ways. */
.extract-warning { flex-wrap: wrap; }
.extract-warning > div { flex: 1 1 14rem; min-width: 0; }

.extract-warning__lead,
.extract-warning__hint {
  overflow-wrap: anywhere;
}

.extract-warning__lead { margin: 0; font-size: var(--text-sm); }

.extract-warning__hint {
  margin: var(--space-2xs) 0 0;
  font-size: var(--text-sm);
  color: var(--text-muted);
}

.samintecknad-list {
  margin: var(--space-sm) 0;
  padding-left: var(--space-lg);
}

.prior-list {
  list-style: none;
  padding: 0;
  margin: var(--space-2xs) 0 0;
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

/* No bullets, so a gap keeps two valuations apart when a narrow column
   wraps each one onto several lines. */
.prior-list li + li { margin-top: var(--space-2xs); }

.prior-seg { white-space: nowrap; }

/* Figures in columns, so the lines compare at a glance. */
.prior-amount { font-variant-numeric: tabular-nums; }

/* AspInput's hint is --text-xs by default; the earlier value is read beside the
   number being typed, so it takes the field's own size. On the row, not the
   AspInput: its class lands on the inner <input> (inheritAttrs: false). */
.prior-hinted :deep(.field__message--hint) {
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.dropzone {
  border: 2px dashed var(--border-card);
  border-radius: var(--radius-lg);
  padding: var(--space-xl);
  margin: var(--space-md) 0;
  text-align: center;
  cursor: pointer;
  transition: border-color var(--transition-moderate), background-color var(--transition-moderate);
}
.dropzone.dragging,
.dropzone:hover {
  border-color: var(--brand-primary);
  background-color: var(--surface-card-inner);
}

.dropzone-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-xs);
}
.multi-file-icon {
  color: var(--brand-primary);
  margin-bottom: var(--space-xs);
}
.dropzone-headline {
  font-weight: 600;
  font-size: var(--text-base);
  margin: 0;
}

.file-list-wrapper { text-align: left; cursor: default; }
.file-list-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-xs);
  padding-bottom: var(--space-xs);
  border-bottom: 1px solid var(--border-card);
}
.file-count {
  font-weight: 600;
  font-size: var(--text-sm);
  color: var(--text-heading-card);
}
.link-button {
  background: none;
  border: none;
  color: var(--brand-primary);
  font-weight: 600;
  font-size: var(--text-sm);
  cursor: pointer;
  padding: 0;
}
.link-button:hover { filter: brightness(1.15); }

.file-list { list-style: none; padding: 0; margin: 0; }
.file-list li {
  display: grid;
  grid-template-columns: auto 1fr auto auto;
  gap: var(--space-sm);
  align-items: center;
  padding: var(--space-xs) 0;
  border-bottom: 1px solid var(--border-card);
}
.file-list li:last-child { border-bottom: 0; }
.file-icon {
  display: inline-flex;
  color: var(--text-muted);
}
.file-name { font-weight: 500; overflow-wrap: anywhere; }
.file-size { color: var(--text-muted); font-size: var(--text-xs); font-family: monospace; }
/* The per-file remove control is AspButton variant="ghost" size="icon" — the
   DS owns its paint, hover, focus ring and the 44px square target (§3.23
   rule-4), so the .file-remove rules are gone. The former red hover tint goes
   with them: it was a hard-coded rgba/#hex pair outside the token system, and
   the label ("Ta bort <fil>") already carries the destructive meaning. */

/* .btn-secondary is gone entirely — all four of its usages were <button>s and
   they are AspButton variant="secondary" now.

   .btn-primary SURVIVES, and deleting it would be the trap in this file: two of
   its three usages are the Done-step <a download> links (:365, :373), not
   buttons. AspButton renders a <button>, which cannot carry href/download, so
   those anchors stay native and keep needing a rule.

   What changed is the metrics: they are re-pointed at AspButton's size="md" box
   (--space-xs/--space-md padding, --radius-md) because they now sit in
   .done-actions directly beside a DS secondary button, and a link 8px taller
   with a rounder corner than the button next to it reads as a mistake. §3.83 —
   the outlier adopts. Fill and ink are unchanged. */
.btn-primary {
  padding: var(--space-xs) var(--space-md);
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  cursor: pointer;
  font-size: var(--text-base);
  font-weight: var(--font-weight-medium);
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  text-decoration: none;
  transition: filter var(--transition-moderate);
  background-color: var(--brand-primary);
  color: var(--text-on-fixed-light);
}
.btn-primary:hover:not(:disabled) { filter: brightness(1.15); }
.btn-primary:disabled { opacity: 0.5; cursor: not-allowed; }

.action-row {
  display: flex;
  justify-content: space-between;
  gap: var(--space-md);
  margin-top: var(--space-lg);
}

.done-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-lg);
  margin-top: var(--space-lg);
}

/* Loading indication — indeterminate horizontal progress bar with a
 * travelling fill band. Replaces the per-row 16px spinner (#937/#100)
 * which the operator could not see animate on desktop: a full-width
 * bar with a wide travelling band is unambiguous as motion, and the
 * paired .progress-status text gives the operator real timing
 * intuition about which phase the backend is in. */
.progress-bar {
  position: relative;
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background-color: var(--border-card);
  overflow: hidden;
  margin: var(--space-md) 0 var(--space-sm);
}
.progress-bar--lg {
  height: 10px;
  margin: var(--space-xl) 0 var(--space-md);
}
.progress-bar__fill {
  position: absolute;
  top: 0;
  left: -35%;
  width: 35%;
  height: 100%;
  background-color: var(--brand-primary);
  border-radius: 3px;
  animation: progress-slide 1.4s ease-in-out infinite;
}
@keyframes progress-slide {
  0%   { left: -35%; }
  100% { left: 100%; }
}
/* Reduced-motion fallback: fill the whole bar and pulse its opacity
 * across a wide range. Far more visible than the prior 16px circle's
 * 0.4↔1.0 pulse, while still honoring the user's motion preference. */
@keyframes progress-pulse {
  0%, 100% { opacity: 0.35; }
  50%      { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .progress-bar__fill {
    width: 100%;
    left: 0;
    animation-name: progress-pulse;
  }
}

.progress-status {
  text-align: center;
  font-size: var(--text-sm);
  color: var(--text-muted);
  margin: 0 0 var(--space-md);
  /* Reserve one line of height so the bar doesn't jump when the text
   * swaps to a longer/shorter phase label. */
  min-height: 1.4em;
}

.progress-files {
  list-style: none;
  padding: 0;
  margin: 0;
}
.progress-files li {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-xs) 0;
  font-size: var(--text-sm);
  color: var(--text-muted);
}
/* #5972: per-file extract state, right-aligned on each row. */
.file-state {
  margin-left: auto;
  font-weight: 500;
}
.file-state--processing { color: var(--text-muted); }
.file-state--done { color: var(--feedback-success); }
.file-state--failed { color: var(--feedback-error); }

/* Review-step fields. The bordered fieldset boxes carry box-sizing:
   border-box + min-width: 0 so the rendered box never exceeds its
   parent's content area regardless of padding/border, and
   overflow-wrap: anywhere so unbroken Swedish compound words wrap
   inside the bounds rather than push descendants past the right edge
   (#992 root-cause discipline). */
.field-block {
  border: 1px solid var(--border-card);
  border-radius: var(--radius-lg);
  padding: var(--space-md);
  margin-bottom: var(--space-md);
  box-sizing: border-box;
  min-width: 0;
  overflow-wrap: anywhere;
}
.field-block legend {
  padding: 0 var(--space-xs);
  font-weight: 600;
  color: var(--text-heading-card);
  max-width: 100%;
}
.field-row {
  display: grid;
  grid-template-columns: 220px 1fr;
  gap: var(--space-md);
  align-items: center;
  padding: var(--space-xs) 0;
  /* min-width: 0 on grid items so a long label or long input value
     doesn't widen the column past its 220px / 1fr slot. */
  min-width: 0;
}
.field-row > * {
  min-width: 0;
}
/* The row's caption only: `>` so a control whose root is a <label> (AspCheckbox
   in the bilder row, #8420) is not restyled as a caption. */
.field-row > label { font-size: var(--text-sm); color: var(--text-muted); }
/* A date row (system_3 #12811, §3.184): AspDateInput carries its own label,
   above the field, with Rensa in the label row, so it takes the whole row
   instead of the caption column. At ≤768px every row stacks this way. Its
   root takes this file's scope id, hence `> .field`. */
.field-row--date > .field {
  grid-column: 1 / -1;
}

/* AspSelect's root is `display: inline-flex` with a `min-width: 10rem` trigger,
   so in this grid column it would sit at its content width beside fields that
   fill the row. The width is the one thing the DS cannot know; AspTextarea's
   root is already block-level and needs nothing. */
.field-row .select {
  display: flex;
  width: 100%;
}

/* AspCheckbox is its own <label> and already sets the flex row, the gap and
   --text-sm; the class rides its root (inheritAttrs is on there, unlike
   AspTextarea's). What is left is the gap above it and this block's muted ink,
   which the component takes by `color: inherit`. */
.checkbox-row {
  margin-top: var(--space-sm);
  color: var(--text-muted);
}

.field-stack {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* A two-control cell (textarea + checkbox): the caption stays with the
   textarea's first line instead of floating to the middle of the pair. The
   pad is the textarea's own top padding + its 1px border (AspTextarea pads
   var(--space-xs)); measured: the centre lines then sit 0.68px apart. */
.field-row--top { align-items: start; }
.field-row--top > label { padding-top: calc(var(--space-xs) + 1px); }

/* Confidence chips */
.chip {
  display: inline-block;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  font-weight: 600;
  margin: 0 var(--space-2xs);
}
.chip.confident   { background-color: rgba(72, 187, 120, 0.2); color: #38a169; }
.chip.uncertain   { background-color: rgba(237, 137, 54, 0.2); color: #dd6b20; }
.chip.manual      { background-color: rgba(66, 153, 225, 0.2); color: #3182ce; }
.chip.not-found,
.chip.not_found   { background-color: rgba(245, 101, 101, 0.2); color: #e53e3e; }

/* On a migrated row the tint lands on the element that actually carries the
   fill, and NOT on any transparent node inside it: AspInput's `.field__control`
   (its inner <input> is transparent by design), AspSelect's `.select__trigger`
   (a <button>, which no `select` selector reaches — that is what dropped the
   colour code on the two migrated rows until it was measured), and
   AspTextarea's `.field__textarea`. `:deep` is required because the components'
   internals are outside this file's scope id. AspDateInput's fill is its
   `.field__control`, as AspInput's. */
.field-row :deep(.field__input) {
  background-color: transparent;
  border-left: none;
}

/* The tint is MIXED INTO the control fill rather than laid over it as a
   translucent wash. A `background-color: rgba(…, 0.12)` REPLACES the elevated
   fill instead of sitting on top of it, so the 12% colour composited straight
   onto the dark card: measured fill rgb(87,75,65) under ink rgb(66,66,66),
   a contrast of 1.18:1 — text invisible in every field. The whole e2e suite
   passed in that state, including the #877 tint test, because the assertions
   read colours and none of them reads a ratio. color-mix keeps the fill opaque
   and light, so the DS ink stays legible AND the colour code survives; the
   mix resolves per theme because the second operand is the token, not a hex.

/* Confidence tint on the value input/select/textarea — matches the legend
   chips so the operator can scan the form by color: green = säker,
   orange = osäker, blue = manuell (operator edit), red = saknas. */
.field-row.confident :deep(.field__control),
.field-row.confident :deep(.select__trigger),
.field-row.confident :deep(.field__textarea) {
  /* Fallback for an engine without color-mix: the plain elevated fill. It
     loses the colour code and keeps the text readable, which is the right way
     round to degrade. */
  background-color: var(--surface-elevated);
  background-color: color-mix(in srgb, #38a169 12%, var(--surface-elevated));
  border-left: 4px solid #38a169;
}
.field-row.uncertain :deep(.field__control),
.field-row.uncertain :deep(.select__trigger),
.field-row.uncertain :deep(.field__textarea) {
  /* Fallback for an engine without color-mix: the plain elevated fill. It
     loses the colour code and keeps the text readable, which is the right way
     round to degrade. */
  background-color: var(--surface-elevated);
  background-color: color-mix(in srgb, #dd6b20 12%, var(--surface-elevated));
  border-left: 4px solid #dd6b20;
}
.field-row.manual :deep(.field__control),
.field-row.manual :deep(.select__trigger),
.field-row.manual :deep(.field__textarea) {
  /* Fallback for an engine without color-mix: the plain elevated fill. It
     loses the colour code and keeps the text readable, which is the right way
     round to degrade. */
  background-color: var(--surface-elevated);
  background-color: color-mix(in srgb, #3182ce 12%, var(--surface-elevated));
  border-left: 4px solid #3182ce;
}
.field-row.not-found :deep(.field__control),
.field-row.not-found :deep(.select__trigger),
.field-row.not-found :deep(.field__textarea) {
  /* Fallback for an engine without color-mix: the plain elevated fill. It
     loses the colour code and keeps the text readable, which is the right way
     round to degrade. */
  background-color: var(--surface-elevated);
  background-color: color-mix(in srgb, #e53e3e 12%, var(--surface-elevated));
  border-left: 4px solid #e53e3e;
}

/* 'Om verktyget' tab — transparency view of the field-first extractor
   registry, rendered from the build-time JSON snapshot. One row per
   docx-template slot, each row showing the priority-ordered strategy
   chain in plain Swedish. No internal identifiers, no regex strings —
   the audience is a human appraiser, not an engineer. */
.about-tab {
  width: 100%;
  color: var(--text-on-light);
}
.about-intro {
  margin: 0 0 var(--space-sm);
  color: var(--text-on-light);
}
.about-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
  align-items: baseline;
  margin: 0 0 var(--space-lg);
  padding: var(--space-xs) var(--space-sm);
  border-radius: var(--radius-sm);
  background-color: var(--surface-card-inner);
  font-size: var(--text-sm);
}
.about-fields {
  margin: 0;
  display: grid;
  grid-template-columns: 1fr;
  gap: 0;
  border-top: 1px solid var(--border-card);
}
.about-field {
  display: grid;
  grid-template-columns: minmax(170px, 220px) 1fr;
  gap: var(--space-md);
  padding: var(--space-sm) 0;
  border-bottom: 1px solid var(--border-card);
  align-items: start;
}
.about-field dt {
  margin: 0;
}
.about-field dd {
  margin: 0;
}
.about-field-key {
  display: block;
  font-weight: 600;
  font-size: var(--text-base);
  color: var(--text-on-light);
}
.about-field-desc {
  display: block;
  margin-top: 2px;
}
.about-chain {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.about-chain-step {
  display: flex;
  gap: var(--space-sm);
  align-items: baseline;
  font-size: var(--text-sm);
  line-height: 1.45;
}
.about-chain-rank {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  min-width: 1.5em;
}
.about-chain-text {
  flex: 1 1 auto;
  color: var(--text-on-light);
}
@media (max-width: 640px) {
  .about-field {
    grid-template-columns: 1fr;
    gap: var(--space-xs);
  }
  /* #8423: the phone footer grammar (§3.114 decision 7): stacked, full width,
     primary first. The DOM keeps Avbryt first for the desktop row. */
  .action-row {
    flex-direction: column-reverse;
    gap: var(--space-xs);
  }
  /* Full width, and a label wider than the card wraps rather than clipping
     at both ends: "Generera värdeutlåtande →" needs 232px of a 224px button
     at 390. AspButton is padding-driven, so the box grows with the lines. */
  .action-row > * { width: 100%; }
  /* `.btn` here outranks AspButton's own `.btn { white-space: nowrap }`; the
     label span (a flex item) may then shrink to its longest word and wrap. */
  .action-row > .btn { white-space: normal; line-height: 1.25; text-align: center; }
  .action-row :deep(.btn__label) { min-width: 0; }
}

/* Provenance disclosure */
.provenance { margin-top: var(--space-lg); }
.provenance summary { cursor: pointer; font-weight: 600; padding: var(--space-xs) 0; }
.provenance-doc { margin-top: var(--space-md); }
.provenance-doc h5 { margin: 0 0 var(--space-xs); font-size: var(--text-sm); }
.provenance-scroll { overflow-x: auto; }
.provenance table { width: 100%; border-collapse: collapse; font-size: var(--text-xs); }
.provenance td { padding: 4px 8px; border-bottom: 1px solid var(--border-card); }
.provenance-key { color: var(--text-muted); font-family: monospace; }

/* Top-level tab nav: matches the tonal weight of the rest of the page
 * (no heavy underline; the active button gets a brand-coloured rule).
 * Lives outside the .step chrome so it can wrap the whole wizard. */
/* Layout only. The members are AspSegmented's, so the DS owns their paint,
   the selected-member cue, hover, focus ring and keyboard model; the former
   .tab-button rules are deleted rather than reduced, because a scoped rule
   here would land on the DS elements and override the primitive this port
   just adopted (#4323/#4324 measured that live). */
.tab-nav {
  display: flex;
  margin: 0 0 var(--space-lg) 0;
  width: 100%;
}

/* History tab */
.history-tab { width: 100%; }
.history-toolbar {
  display: flex;
  justify-content: center;
  gap: var(--space-sm);
  margin-bottom: var(--space-md);
}
.history-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}
.history-table th,
.history-table td {
  padding: var(--space-xs) var(--space-sm);
  border-bottom: 1px solid var(--border-card);
  text-align: left;
  vertical-align: top;
}
.history-table th { color: var(--text-muted); font-weight: 600; }
.history-table .nowrap { white-space: nowrap; }
.history-table .actions-col,
.history-table .actions-cell {
  text-align: right;
  white-space: nowrap;
}
.history-table .actions-cell .link-button + .link-button {
  margin-left: var(--space-sm);
}

/* Row action menu (#1173): one kebab trigger per row + a small popover
   holding Redigera / .docx / .pdf / Radera. Frees horizontal space so
   the Name column can stay readable on one line. */
.row-menu { position: relative; display: inline-block; }
/* The trigger is AspButton variant="ghost" size="icon"; the class survives the
   port only as the e2e selector hook (processed-valuations.spec.ts binds
   `.row-menu-trigger`), and the DS root is what carries it. Resting and hover
   paint belong to the DS now. The one cue the DS cannot express is "this menu
   is open", so that single rule stays — keyed off the aria-expanded the
   trigger already sets, not off a parent class. */
.row-menu-trigger[aria-expanded='true'] {
  background: var(--surface-card-inner);
}
.row-menu-popover {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  z-index: 10;
  display: flex;
  flex-direction: column;
  min-width: 140px;
  background: var(--surface-elevated, #f9f9f9);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-sm);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
}
.row-menu-item {
  background: none;
  border: none;
  text-align: left;
  padding: var(--space-xs) var(--space-sm);
  font: inherit;
  color: var(--text-on-light);
  cursor: pointer;
}
.row-menu-item:hover {
  background: rgba(255, 179, 0, 0.15);
}
.row-menu-item--danger { color: var(--feedback-error, #c0392b); }
/* Stays, with the native it paints — see the hold at the control. The
   transparent rest state IS the affordance here, not an unfinished migration.
   What it reveals is exactly AspInput's box (#8503): the field's fill and
   control border on hover, its two-tone focus pair on focus. The tokens it
   borrowed before were for the inside of the dark card; the history sits on
   the page, where they put the focused name at 3.84:1 in light. */
.history-name-input {
  width: 100%;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  padding: 2px 4px;
  font: inherit;
  color: inherit;
}
.history-name-input:hover {
  background: var(--surface-elevated);
  border-color: var(--border-control);
}
/* AspInput's .field__control:focus-within pair: the ring alone measures
   2.32:1 on the light page, so the --text-body border carries the edge. */
.history-name-input:focus {
  outline: none;
  background: var(--surface-elevated);
  border-color: var(--text-body);
  box-shadow: var(--shadow-focus);
}

/* #8465: the history as cards below 640px (§3.114 decision 6). */
.history-cards {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}
.history-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs);
  /* The view centres its text; a card's edges are its left padding edge. */
  text-align: left;
  padding: var(--space-sm) var(--space-md);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-lg);
  overflow-wrap: anywhere;
}
.history-card__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-sm);
}
/* A long LGH + förening + org number wraps under itself, never under the value. */
.history-card__property { flex: 1; min-width: 0; }
.history-card__value {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.history-card__meta { color: var(--text-muted); font-size: var(--text-sm); }
.history-card__meta .nowrap { white-space: nowrap; }
.history-card__actions {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  margin-top: var(--space-2xs);
}
.history-card__actions .history-name-input { flex: 1; min-width: 0; }
/* No hover on a touch screen, so the rest-state box the table reveals on
   hover would never show: draw its boundary at rest. currentColor-derived so
   it follows the ink in both themes; 75% because the light theme's ink over
   its surface needs >= ~61% to clear the 3:1 non-text floor (60% measured
   2.9:1; 75% gives ~4.2:1). */
@media (hover: none) {
  /* At rest only: focus takes AspInput's --text-body border (#8503), which
     this later, equally specific rule would otherwise override. */
  .history-card .history-name-input:not(:focus) {
    border-color: color-mix(in srgb, currentColor 75%, transparent);
  }
}
@media (max-width: 640px) {
  /* Two equal halves do not fit at 390: stacked, full width, CSV first. */
  .history-toolbar { flex-direction: column; }
  .history-toolbar > * { width: 100%; }
}

/* Mobile */
@media (max-width: 768px) {
  .field-row { grid-template-columns: 1fr; gap: var(--space-2xs); }
  .field-row > label { font-size: var(--text-xs); text-transform: uppercase; letter-spacing: 0.05em; }
  .field-row--top > label { padding-top: 0; }
}
</style>

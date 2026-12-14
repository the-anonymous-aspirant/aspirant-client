<template>
  <!-- In a review the dialog cannot be dismissed while a write is in flight:
       closing then would end the review before its outcome is counted. -->
  <!-- Every exit asks first when something is unsent: the draft's fields,
       or a typed cancel reason (system_3 #11670, §3.166; A1's guard). -->
  <AspModal :open="open" :title="title" size="lg" :dismissible="!(reviewing && busy)" @update:open="onOpenChange">
    <ReadState v-if="!detail" :state="loadError ? 'failed' : 'loading'" heading="The invoice could not be loaded" message="We could not reach the server. Try again." loading-label="Loading" retry-label="Try again" @retry="load" />

    <div v-else ref="editor" class="editor" data-test="invoice-editor" :data-status="invoice.status" :inert="unsentAsking || undefined" @focusout="settleFooter">
      <!-- Issued or cancelled: the record, read-only. -->
      <template v-if="!isDraft">
        <dl class="facts">
          <div><dt>Invoice number</dt><dd data-test="invoice-number">{{ invoice.invoice_number }}</dd></div>
          <div><dt class="fact-label">Issue date<AspLabelHint label="Issue date" :content="hints.issueDate" /></dt><dd data-test="invoice-issue-date">{{ writtenDay(invoice.issue_date) }}</dd></div>
          <div><dt>Status</dt><dd><AspBadge :status="invoice.status === 'cancelled' ? 'negative' : 'positive'" :tip="statusTip" data-test="invoice-status">{{ statusLabel }}</AspBadge></dd></div>
          <div><dt>Client</dt><dd data-test="invoice-client">{{ clientName }}</dd></div>
          <div><dt class="fact-label">Service<AspLabelHint label="Service" :content="hints.serviceFrom" /></dt><dd>{{ serviceLabel }}</dd></div>
          <div><dt>Total</dt><dd>{{ formatMoney(invoice.total_cents, invoice.currency) }}</dd></div>
        </dl>
        <p v-if="invoice.status === 'cancelled'" class="statement" data-test="invoice-cancelled">
          Cancelled on {{ writtenBerlinDay(invoice.cancelled_at) }}: {{ invoice.cancel_reason }}
        </p>
        <p v-else class="statement" data-test="invoice-readonly">
          An issued invoice can't be changed. To correct it, cancel it and issue a new one.
        </p>
        <!-- Phone: one block per item instead of a table that scrolls
             sideways (#8399 spec §6.3). -->
        <ul v-if="narrow" class="item-blocks">
          <li v-for="it in detail.line_items" :key="it.id" class="item-block" data-test="issued-item">
            <span class="text">{{ it.description }}</span>
            <span class="item-block__sum">
              <span class="muted">{{ decimalFromMinor(it.quantity_milli, 3) }} × {{ formatMoney(it.unit_price_cents, invoice.currency) }}</span>
              <span class="num">{{ formatMoney(it.line_total_cents, invoice.currency) }}</span>
            </span>
          </li>
        </ul>
        <div v-else class="items-wrap">
        <table class="items">
          <thead><tr><th>Description</th><th class="num">Quantity</th><th class="num">Unit price</th><th class="num">Total</th></tr></thead>
          <tbody>
            <tr v-for="it in detail.line_items" :key="it.id" data-test="issued-item">
              <td class="text">{{ it.description }}</td>
              <td class="num">{{ decimalFromMinor(it.quantity_milli, 3) }}</td>
              <td class="num">{{ formatMoney(it.unit_price_cents, invoice.currency) }}</td>
              <td class="num">{{ formatMoney(it.line_total_cents, invoice.currency) }}</td>
            </tr>
          </tbody>
        </table>
        </div>
        <div class="downloads">
          <!-- The file's format and size, before the download (system_3
               #13293, design ack c83384 1). PDF keeps the link as it was;
               a picture format is made by the server from the same PDF, so
               it is a button that shows it is working. -->
          <ExportFormat v-model="pdfChoice" surface="editor" test="invoice-pdf-format" class="downloads__format" />
          <a v-if="!pictureChosen" class="link-button" :href="pdfUrl" data-test="invoice-pdf" target="_blank" rel="noopener" @click="onDownload">{{ downloadLabel }}</a>
          <AspButton v-else ref="pictureButton" variant="secondary" :loading="pictureDownloading" data-test="invoice-pdf" @click="downloadPicture">{{ downloadLabel }}</AspButton>
          <p v-if="pictureCaption" class="downloads__line muted" data-test="invoice-pdf-caption">{{ pictureCaption }}</p>
          <p v-if="pdfErrorText" class="downloads__line error refusal" role="alert" data-test="invoice-pdf-error">{{ pdfErrorText }}</p>
        </div>
        <iframe
          v-if="!narrow && previewUrl"
          class="pdf-preview"
          :src="previewUrl"
          :title="`PDF of invoice ${invoice.invoice_number}`"
          data-test="invoice-pdf-preview"
        ></iframe>

        <section class="detail-block" data-test="invoice-payments">
          <h3>Payments covered</h3>
          <ul>
            <li v-for="p in detail.payments" :key="p.id" data-test="invoice-payment">
              {{ paymentSummary(p) }} · {{ formatMoney(p.gross_cents, p.currency) }}
              <span v-if="followsLine(p)" class="muted follows" data-test="invoice-payment-follows">{{ followsLine(p) }}</span>
            </li>
          </ul>
        </section>

        <section class="detail-block" data-test="invoice-history">
          <h3>History</h3>
          <p v-if="historyError" class="error refusal">{{ historyError }}</p>
          <ol v-else class="history">
            <li v-for="e in history" :key="e.id" data-test="history-event">
              <strong>{{ actionLabel(e.action) }}</strong> · {{ formatTime(e.created_at) }}
            </li>
          </ol>
        </section>
        <div v-if="cancelling" ref="cancelStep" class="cancel-step" data-test="cancel-step">
          <AspTextarea ref="cancelReasonInput" v-model="cancelReason" label="Reason for the cancellation (Storno)" :rows="2" required :error="fieldErrors.cancelReason" data-test="cancel-reason" />
          <p class="hint">It stays on record as cancelled. Its payments can go on a new invoice.</p>
        </div>
      </template>

      <!-- Draft: editable. -->
      <template v-else>
        <div class="row">
          <div class="row__client full-select" :data-needed="needed.client ? '' : undefined">
            <AspSelect v-model="form.client_id" searchable :options="clientOptions" label="Client" :label-hint="hints.client" data-test="draft-client" />
          </div>
          <!-- What issuing still needs is marked at its field from the moment
               the draft opens (system_3 #12274 ruling 1). Like the address, in
               its own grid row under the select, so the dates do not move. -->
          <p v-if="needed.client" class="row__address needed" data-test="draft-needed-client">{{ needed.client }}</p>
          <!-- The address this invoice will print, read before Accept
               (system_3 #11554, #11497 item 14; operator c71213 on #10985;
               design ack on #11554). It is the client's record as the PDF's
               recipient block prints it under the name: one line per line,
               trimmed, empty lines dropped. The email is not shown, because
               the invoice does not print it. It sits in its own grid row
               under the select, not in the select's cell: the row aligns its
               fields to their lower edge, and a taller Client cell would push
               the dates down (§3.72). No address, no block: the lines further
               down already say so. -->
          <div v-if="chosenClientAddressLines.length" class="row__address" data-test="draft-client-address">
            <span class="muted row__address-caption">Address on the invoice</span>
            <span v-for="(line, i) in chosenClientAddressLines" :key="i" data-test="draft-client-address-line">{{ line }}</span>
            <span class="muted row__address-change">To change it, edit the client under Clients.</span>
          </div>
          <!-- The wrapper carries the needed mark that focusNeeded() reads.
               The note and marks stay the line under the two dates, never
               the field's error (system_3 #12811, §3.184 Decision 4). -->
          <div class="date-field" :data-needed="needed.date ? '' : undefined">
            <AspDateInput type="date" v-model="form.service_date_from" label="Service date (from)" :label-hint="hints.serviceFrom" data-test="draft-from" />
          </div>
          <div class="date-field">
            <AspDateInput type="date" v-model="form.service_date_to" label="Service until (optional)" :label-hint="hints.serviceUntil" data-test="draft-to" />
          </div>
          <AspInput v-if="!kleinunternehmer" ref="vat" v-model="form.vat_percent" label="VAT rate (%)" :label-hint="hints.vatRate" :error="fieldErrors.vat" class="row__vat" data-test="draft-vat" />
        </div>
        <!-- Under the two dates rather than inside one: the row aligns its
             fields to their lower edge. -->
        <p v-if="needed.date" class="needed" :data-level="needed.dateBlocks ? 'needed' : 'note'" data-test="draft-needed-date">{{ needed.date }}</p>

        <div class="lines" data-test="draft-lines">
          <div v-for="(line, i) in form.lines" :key="line.key" class="line" :class="{ 'line--captioned': captioned(i) }" data-test="draft-line">
            <!-- The first-line-only caption reads as a table header, which a
                 phone's stacked blocks are not: there every line is captioned. -->
            <!-- AspInput forwards class to its <input>, not its root, so each
                 grid cell is a wrapper. -->
            <div class="line__desc" :data-needed="needed.lines[i].description ? '' : undefined">
              <LineDescriptionInput v-model="line.description" :label="captioned(i) ? 'Description' : ''" :label-hint="captioned(i) ? hints.description : null" :aria-label="`Description, line ${i + 1}`" />
              <p v-if="needed.lines[i].description" class="needed" data-test="draft-needed-description">Needed to issue: say what the work was.</p>
            </div>
            <!-- Quantity and Unit price ask for the number keyboard, as the
                 payment and expense dialogs' Amount does (system_3 #12304
                 ruling 1). -->
            <div class="line__num" :data-needed="needed.lines[i].quantity ? '' : undefined">
              <AspInput
                :ref="`line-${line.key}-quantity`"
                v-model="line.quantity"
                inputmode="decimal"
                :label="captioned(i) ? 'Quantity' : ''"
                :aria-label="`Quantity, line ${i + 1}`"
                :error="lineRefused(line, 'quantity')"
              />
              <p v-if="needed.lines[i].quantity" class="needed" data-test="draft-needed-quantity">Needed to issue: a quantity above zero.</p>
            </div>
            <div class="line__num" :data-needed="needed.lines[i].price ? '' : undefined">
              <AspInput
                :ref="`line-${line.key}-price`"
                v-model="line.price"
                inputmode="decimal"
                :label="captioned(i) ? priceLabel : ''"
                :label-hint="captioned(i) ? priceHint : null"
                :aria-label="`Unit price, line ${i + 1}`"
                :error="lineRefused(line, 'price')"
              />
              <p v-if="needed.lines[i].price" class="needed" data-test="draft-needed-price">Needed to issue: a price above zero.</p>
            </div>
            <span class="line__total">{{ lineTotalLabel(line) }}</span>
            <AspButton variant="ghost" size="sm" class="line__remove" :aria-label="`Remove line ${i + 1}`" :disabled="busy" @click="form.lines.splice(i, 1)">Remove</AspButton>
            <!-- A refusal about this line, under it, across the whole row
                 (system_3 #12298 ruling 1). The field it names is marked. -->
            <p v-if="lineErrors[line.key]" class="error line__error refusal" role="alert" data-test="draft-line-error">{{ lineErrors[line.key].text }}</p>
          </div>
          <p v-if="!form.lines.length" class="needed" data-test="draft-needed-lines">Needed to issue: at least one line.</p>
          <span :data-needed="form.lines.length ? undefined : ''" class="line__add-wrap">
            <AspButton variant="secondary" size="sm" class="line__add" data-test="draft-add-line" :disabled="busy" @click="addLine()">Add line</AspButton>
          </span>
        </div>

        <!-- The invoice's own total, from the form as ze types (ruling 5):
             with VAT, the net, the VAT inside the gross, and the gross. No
             total while a line or the rate is not a number. -->
        <dl v-if="draftTotals" class="totals" data-test="draft-total">
          <template v-if="!kleinunternehmer">
            <div><dt>Net</dt><dd data-test="draft-total-net">{{ formatMoney(draftTotals.net, draftCurrency) }}</dd></div>
            <div><dt>VAT {{ draftTotals.ratePercent }} %</dt><dd data-test="draft-total-vat">{{ formatMoney(draftTotals.vat, draftCurrency) }}</dd></div>
          </template>
          <div class="totals__gross"><dt>Total</dt><dd data-test="draft-total-gross">{{ formatMoney(draftTotals.gross, draftCurrency) }}</dd></div>
        </dl>

        <!-- What the draft covers, by amount, payer and day (ruling 5; W2-15):
             the importer's ids say nothing to zir. Each payment is its own line
             and wraps, so nothing scrolls sideways at 360 (§3.122 P3). -->
        <!-- A draft that covers no payment says so, and names the way out
             that exists (system_3 #12318 ruling 4, review point 4). -->
        <p v-if="!coveredPayments.length" class="warnings" role="status" data-test="draft-no-payment">{{ noPaymentLine }}</p>
        <div v-else class="covers" data-test="draft-covers">
          <p ref="coversHead" class="covers__head" tabindex="-1" data-test="draft-covers-head">{{ coversHead }}</p>
          <!-- What happened to the payment, under the line that keeps its
               amount (system_3 #12350 rulings 7 and 10). -->
          <p v-if="coveredPayments.length === 1 && followsLine(coveredPayments[0])" class="muted" data-test="draft-covers-follows">
            {{ followsLine(coveredPayments[0]) }}
          </p>
          <!-- While it covers more than one, each can be taken off; Save
               draft sends it, and the lines stay as they are (#12318
               review point 8). -->
          <ul v-if="coveredPayments.length > 1" class="covers__list">
            <li v-for="p in coveredPayments" :key="p.id" class="covers__item" data-test="draft-covers-item">
              <span data-test="draft-covers-line">{{ paymentLine(p) }}</span>
              <AspButton
                variant="ghost"
                size="sm"
                class="covers__take-off"
                :aria-label="`Take off ${paymentLine(p)}`"
                :disabled="busy"
                data-test="draft-take-off"
                @click="takeOff(p.id)"
              >
                Take off
              </AspButton>
              <span v-if="followsLine(p)" class="muted follows" data-test="draft-covers-follows">{{ followsLine(p) }}</span>
            </li>
          </ul>
          <p v-if="mixedPaymentCurrencies" class="muted" data-test="draft-covers-currencies">The payments are in different currencies.</p>
        </div>
        <!-- Said at once, from the form (ruling 6): the server's warning came
             only with a load or a save, and a press issued before it showed. -->
        <p v-if="difference" class="warnings" role="status" data-test="draft-difference">{{ difference }}</p>
        <ul v-if="otherWarnings.length" class="warnings" data-test="draft-warnings">
          <li v-for="w in otherWarnings" :key="w">{{ w }}</li>
        </ul>

        <!-- In a review (system_3 #11505) Accept is one press, so what it does
             stands here for as long as the draft is open, not behind a first
             press. Outside a review issuing keeps its two presses. -->
        <div v-if="reviewing" class="confirm" data-test="review-accept-note">
          <p>
            <!-- While the page may be out of date the number is not named:
                 it comes from the same refresh (system_3 #12316 review
                 point 4). -->
            {{ stale ? "Accept issues it with the next number and today's date." : `Accept issues it as ${nextNumber} with today's date.` }}
            <template v-if="yearLine"><span data-test="issue-year-line">{{ yearLine }}</span></template>
            It can't be changed or deleted afterwards.
            Reject deletes this draft: the payment stays without an invoice and is offered again next time.
          </p>
          <!-- Ruling 7: with a difference showing, Accept takes two presses
               and the note names what it would issue. -->
          <p v-if="footerDifference" data-test="review-accept-difference">{{ footerDifference }}</p>
          <p v-if="acceptArmed" class="confirm__armed" role="status" data-test="issue-confirm">Press Issue now to issue it with this difference.</p>
        </div>
        <!-- Announced when "Issue now" arms, and focus stays on the button
             (§3.173 Decision 6, system_3 #12313 ruling 4). -->
        <div v-else-if="confirmingIssue" ref="confirm" class="confirm" role="status" data-test="issue-confirm">
          <p id="issue-confirm-text">
            {{ stale ? "Issuing gives it the next number and today's date." : `Issuing gives it number ${nextNumber} and today's date.` }}
            <template v-if="difference">{{ difference }}</template>
            <template v-if="yearLine"><span data-test="issue-year-line">{{ yearLine }}</span></template>
            It can't be changed or deleted afterwards.
          </p>
        </div>

        <!-- The §10 Steuernummer guardrail made visible where issuing
             happens. The button is not disabled: the server is the gate. -->
        <!-- These guard badges pass an empty tip (system_3 #12291): the design
             system's legend is the console's ("warn / draft / in progress"),
             and the line beside each badge already says what is missing. -->
        <div v-if="steuernummerMissing" class="issue-blocked" data-test="draft-issue-blocked">
          <AspBadge status="caution" tip="">Tax number needed to issue</AspBadge>
          <span class="muted">Add a Steuernummer (tax number) in the issuer profile to issue.</span>
        </div>
        <!-- §33 UStDV (system_3 #9835): a client without an address can be
             invoiced up to 250 € gross. The server checks the total at issue
             and its refusal names it; this note only says so up front, and
             turns into a warning once the draft's own gross is over the limit
             (#9949, operator c61373). -->
        <div v-if="addressNeeded" class="issue-blocked" data-test="draft-no-address" data-level="caution">
          <AspBadge status="caution" tip="">Address needed to issue</AspBadge>
          <span v-if="draftCurrency === 'EUR'" class="muted" data-test="draft-no-address-text">
            This invoice totals {{ formatMoney(draftGrossCents, draftCurrency) }} gross. Above {{ formatMoney(limitCents, 'EUR') }} it must name {{ chosenClientName }}'s postal address. {{ addressStep }}
          </span>
          <span v-else class="muted" data-test="draft-no-address-text">
            An invoice in {{ draftCurrency }} must name {{ chosenClientName }}'s postal address. {{ addressStep }}
          </span>
        </div>
        <div v-else-if="chosenClientHasNoAddress" class="issue-blocked" data-test="draft-no-address" data-level="neutral">
          <AspBadge status="neutral" tip="">No client address</AspBadge>
          <span class="muted">Needed over {{ formatMoney(limitCents, 'EUR') }} gross. Add it under Clients.</span>
        </div>
      </template>

    </div>

    <template #footer>
      <!-- Review: Reject deletes the draft, Later keeps it, Accept issues it;
           each one then opens the next (system_3 #11505, operator c70831:
           "edit and click accept or reject easily"). -->
      <!-- One row on a phone too, unlike ModalActions: three short labels fit
           at 360px, and the same three places every time is what makes a run
           of invoices quick. Reject is a ghost on the left, as the dialogs'
           Remove is (§3.143 Decision 6); Accept, the one primary, is last.
           While a difference shows, on a phone Accept takes its own full-width
           row above the other two, so "Accept with this difference" reads
           whole and "Issue now" stands where the first press landed. The
           break keys on the difference, not on the label (system_3 #12928,
           design ack c83535, which amends c70970). -->
      <UnsentAsk v-if="unsentAsking" @keep="keepEditing" @discard="discardUnsent" />
      <!-- A refusal that names no field is said above the buttons, in
           every footer (system_3 #12298 ruling 2). -->
      <div v-else-if="detail && isDraft && reviewing" class="review-footer">
        <p v-if="error" class="error review-footer__refusal refusal" role="alert" data-test="invoice-error">{{ error }}</p>
        <div class="review-actions" :class="{ 'review-actions--difference': footerDifference }" data-test="review-actions">
          <span class="review-actions__reject">
            <AspButton variant="ghost" :disabled="busy || switching" data-test="review-reject" @click="reject($event)">Reject</AspButton>
          </span>
          <AspButton variant="secondary" :disabled="busy || switching" data-test="review-later" @click="later($event)">Later</AspButton>
          <AspButton class="review-actions__accept" :loading="busy || switching" data-test="review-accept" :data-armed="acceptArmed || undefined" @click="accept">{{ acceptLabel }}</AspButton>
        </div>
      </div>
      <ModalActions v-else-if="detail && isDraft" :refusal="error" refusal-test="invoice-error">
        <!-- "Delete draft" arms like every destructive press (§3.173
             Decision 6): "Delete this draft", with what is lost and what
             stays, in the note's place (Decision 8). -->
        <template #destructive>
          <AspButton
            ref="deleteButton"
            variant="destructive"
            :loading="pressedNow('deleteButton')"
            :disabled="busy"
            data-test="draft-delete" :data-armed="confirmingDelete || undefined" @click="remove">
            {{ confirmingDelete ? 'Delete this draft' : 'Delete draft' }}
          </AspButton>
        </template>
        <template v-if="confirmingDelete" #note>
          <p class="draft-delete-effect" role="status" data-test="draft-delete-effect">The draft's lines and wording are lost. Its payments stay and can be invoiced again.</p>
        </template>
        <!-- While any write of the draft runs, only the pressed button shows
             it working and every other one that sends is disabled (system_3
             #12322 ruling 1): a save during an issue closed the dialog with
             the issue still running behind it. -->
        <AspButton ref="saveButton" variant="secondary" :loading="pressedNow('saveButton')" :disabled="busy" data-test="draft-save" @click="save">Save draft</AspButton>
        <!-- Not drawn for a draft that covers no payment (system_3 #12318).
             One button that arms: "Issue invoice…" becomes "Issue now" in
             place, so focus stays on it (system_3 #12313 ruling 4). -->
        <AspButton
          v-if="confirmingIssue || coveredPayments.length"
          ref="issueButton"
          :loading="pressedNow('issueButton')"
          :disabled="busy"
          :data-test="confirmingIssue ? 'issue-confirm-button' : 'draft-issue'"
          @click="confirmingIssue ? issue($event) : armIssue($event)"
        >
          {{ confirmingIssue ? 'Issue now' : 'Issue invoice…' }}
        </AspButton>
      </ModalActions>
      <ModalActions v-else-if="detail && invoice.status === 'issued'" :refusal="error" refusal-test="invoice-error">
        <template #destructive>
          <AspButton v-if="!cancelling" variant="destructive" data-test="invoice-cancel" @click="startCancel">Cancel invoice (Storno)…</AspButton>
          <AspButton v-else ref="cancelConfirmButton" variant="destructive" :loading="busy" data-test="invoice-cancel-confirm" @click="cancel($event)">Cancel this invoice</AspButton>
        </template>
        <AspButton variant="secondary" :disabled="busy" data-test="editor-close" @click="onOpenChange(false)">Close</AspButton>
        <AspButton v-if="reviewing" :disabled="busy" data-test="review-next" @click="requestNext">Next</AspButton>
      </ModalActions>
      <!-- Not loaded, or cancelled. In a review a draft that is gone or no
           longer a draft is passed over, never a dead end. -->
      <ModalActions v-else :refusal="error" refusal-test="invoice-error">
        <AspButton variant="secondary" :disabled="busy" data-test="editor-close" @click="onOpenChange(false)">Close</AspButton>
        <AspButton v-if="reviewing" :disabled="busy" data-test="review-next" @click="requestNext">Next</AspButton>
      </ModalActions>
    </template>
  </AspModal>
</template>

<script>
  import { AspBadge, AspButton, AspDateInput, AspInput, AspLabelHint, AspModal, AspSelect, AspTextarea } from '@aspirant/design-system';
  import axios from 'axios';
  import ReadState from '../ReadState.vue';
  import LineDescriptionInput from './LineDescriptionInput.vue';
  import ModalActions from './ModalActions.vue';
  import UnsentAsk from './UnsentAsk.vue';
  import { unsentGuard } from './unsentGuard.js';
  import { clientLabels, labelOf } from './clientLabels.js';
  import { ArmedPress } from './armedPress.js';
  import { FIELD_HINTS } from './fieldHints.js';
  import { paymentParts, paymentSummary, shownReference } from './ledgerRows.js';
  import {
    KLEINBETRAG_LIMIT_CENTS,
    SOURCE_LABELS,
    STATUS_LABELS,
    STATUS_TIPS,
    cancelInvoice,
    decimalFromMinor,
    deleteDraft,
    errorOf,
    formatBerlinDay,
    writtenBerlinDay,
    formatDay,
    writtenDay,
    formatMoney,
    getInvoice,
    exportImage,
    invoicePdfUrl,
    listAuditEvents,
    listRemovedExpenses,
    listRemovedPayments,
    issueInvoice,
    percentFromBp,
    rateBpFromPercent,
    saveBlob,
    updateDraft,
  } from './api.js';
  import { amountValue, readAmount, showAmount } from './amounts.js';
  import { issueRefusalText, saveRefusalText } from './issueRefusals.js';
  import { focusAfterRefusal } from './refusalFocus.js';
  import { ownEntry, refusalOf, withoutRowIds } from './refusals.js';
  import { showRemovedLabel } from './removedLabel.js';
  import ExportFormat from './ExportFormat.vue';
  import { captionTail, fileNameFor, formatLabel, rememberedChoice, wireOf } from './exportFormat.js';
  import { latestRead } from './latestRead.js';
  import { keptCents, paymentLine as refundPaymentLine, rowsByPayment } from './refundRows.js';

  // A line's server field, as the editor's part of that line.
  const LINE_PARTS = { quantity_milli: 'quantity', unit_price_cents: 'price' };

  // A refusal the editor makes itself, carrying where it belongs.
  const refusalAt = (at) => Object.assign(new Error(at.text), { refusal: at });

  let lineKey = 0;

  // The file name the server gives in Content-Disposition, if any.
  const attachmentName = (headers) => {
    const m = /filename="([^"]+)"/.exec((headers && headers['content-disposition']) || '');
    return m ? m[1] : '';
  };

  // The VAT inside a gross at bp basis points, gross × bp / (10000 + bp)
  // rounded half away from zero, as aspirant-server's vatShareOfGross
  // (system_3 #12261), so the dialog's figures are the invoice's.
  function vatShareOfGross(gross, bp) {
    const d = 10000 + bp;
    const p = gross * bp;
    return p >= 0 ? Math.floor((2 * p + d) / (2 * d)) : -Math.floor((-2 * p + d) / (2 * d));
  }

  // One invoice (spec §4.5–4.6). A draft is edited here; issuing hands the
  // number and the date to the server, after which the invoice is a
  // read-only record that can only be cancelled (Storno).
  export default {
    name: 'InvoiceEditor',
    components: { AspBadge, AspButton, AspDateInput, AspInput, AspLabelHint, AspModal, AspSelect, AspTextarea, ExportFormat, LineDescriptionInput, ModalActions, ReadState, UnsentAsk },
    mixins: [unsentGuard],
    props: {
      open: { type: Boolean, default: false },
      invoiceId: { type: Number, default: null },
      clients: { type: Array, default: () => [] },
      // The stored PayPal refund and reversal rows, and whether they were
      // read ('ok'): Kept and ruling 7's line (system_3 #12350).
      refundRows: { type: Array, default: () => [] },
      refundRowsRead: { type: String, default: 'pending' },
      kleinunternehmer: { type: Boolean, default: true },
      nextNumber: { type: String, default: '' },
      // The last refresh failed: no number is named (system_3 #12316).
      stale: { type: Boolean, default: false },
      // "Your numbers still start with 2026. …" from 1 January while the
      // prefix is an earlier year, else '' (system_3 #12306 ruling 2).
      yearLine: { type: String, default: '' },
      // The issuer profile has no Steuernummer, so the server will refuse to
      // issue (§10); the editor says so before the attempt.
      steuernummerMissing: { type: Boolean, default: false },
      // Set while the page walks a list of drafts one at a time (system_3
      // #11505): `{ index, total }`, index from 1. The editor then shows the
      // counter and Reject / Later / Accept, and reports each outcome with
      // `reviewed` instead of closing; the page opens the next draft.
      review: { type: Object, default: null },
    },
    // `deleted` names a draft "Delete draft" removed, and how many payments
    // it covered, so the list can leave a line where it stood (#12301).
    emits: ['update:open', 'changed', 'reviewed', 'deleted'],
    data() {
      return {
        detail: null,
        hints: FIELD_HINTS,
        limitCents: KLEINBETRAG_LIMIT_CENTS,
        loadError: false,
        // How many rows Transactions' removed view holds, for the empty
        // draft's line; null until read (system_3 #12318).
        removedRowCount: null,
        form: { client_id: 0, service_date_from: '', service_date_to: '', vat_percent: '19', lines: [] },
        busy: false,
        // The ref of the button whose write is running, so that only it shows
        // loading (system_3 #12322 ruling 1).
        running: '',
        // True while a review loads its next draft over the one just decided.
        switching: false,
        error: '',
        // Refusals about one field, said there (system_3 #12298): the VAT
        // rate and the Storno reason, and per line { text, part, value }.
        fieldErrors: { vat: '', cancelReason: '' },
        lineErrors: {},
        confirmingIssue: false,
        // "Delete draft" armed (system_3 #12313 ruling 3).
        confirmingDelete: false,
        cancelling: false,
        cancelReason: '',
        history: [],
        historyError: '',
        previewUrl: '',
        // A cancelled invoice's file is a marked copy the server makes when
        // asked; true when it could not (system_3 #12267).
        markFailed: false,
        // The download's format and size, remembered in this browser, and a
        // picture download's state and refusal (#13293).
        pdfChoice: rememberedChoice('editor'),
        pictureDownloading: false,
        pictureError: '',
        // Where an exit that asked goes once it is discarded: 'close', or
        // 'next' for a review's Next (system_3 #11670).
        unsentExit: 'close',
        // The difference the footer was last laid out for. It follows the
        // form only when ze leaves a field, never while ze types (#12274
        // review point 5), so Accept does not change under the pointer.
        footerDifference: '',
        // Accept armed by a press over a difference (#12274 ruling 7).
        acceptArmed: false,
        narrow: typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches,
      };
    },
    // Only the latest read's answer or failure is used (system_3 #12320). Made
    // here, not in created(): the immediate `open` watcher loads before it.
    beforeCreate() {
      this.detailRead = latestRead();
      this.previewRead = latestRead();
      this.historyRead = latestRead();
      // The removed-row count under a draft (system_3 #13701).
      this.removedCountRead = latestRead();
    },
    created() {
      // armedPress.js (system_3 #12313, §3.173 Decisions 6 and 7). Each
      // armed button's piece sets its own flag back when it disarms.
      this.issueArm = new ArmedPress(() => (this.confirmingIssue = false));
      this.deleteArm = new ArmedPress(() => (this.confirmingDelete = false));
      this.acceptArm = new ArmedPress(() => (this.acceptArmed = false));
      // Waits only: the review's next draft, and "Cancel this invoice",
      // each stand where the last press landed.
      this.reviewWait = new ArmedPress();
      this.cancelWait = new ArmedPress();
    },
    mounted() {
      this.narrowQuery = window.matchMedia('(max-width: 640px)');
      this.onNarrowChange = (e) => {
        this.narrow = e.matches;
      };
      this.narrowQuery.addEventListener('change', this.onNarrowChange);
    },
    beforeUnmount() {
      for (const arm of [this.issueArm, this.deleteArm, this.acceptArm, this.reviewWait, this.cancelWait]) arm.disarm();
      this.dropReads();
      this.clearPreview();
      if (this.narrowQuery) this.narrowQuery.removeEventListener('change', this.onNarrowChange);
    },
    computed: {
      invoice() {
        return this.detail ? this.detail.invoice : {};
      },
      isDraft() {
        return this.invoice.status === 'draft';
      },
      reviewing() {
        return !!this.review;
      },
      // While a step's write runs, no exit closes and none asks, the ✕
      // included (system_3 #11670).
      unsentBusy() {
        return this.busy;
      },
      title() {
        // The operator's own wording for the counter (c70806 on #10985).
        // The total stays what it was when the review began, so ze never
        // reads "2 / 6" after deciding 1 of 7; the client follows the counter.
        if (this.reviewing) {
          const counter = `Invoice ${this.review.index} / ${this.review.total}`;
          const who = this.detail && this.isDraft ? this.chosenClientLabel : '';
          return who ? `${counter} · ${who}` : counter;
        }
        if (!this.detail) return 'Invoice';
        return this.isDraft ? 'Draft invoice' : `Invoice ${this.invoice.invoice_number}`;
      },
      statusLabel() {
        return STATUS_LABELS[this.invoice.status] || this.invoice.status;
      },
      statusTip() {
        return STATUS_TIPS[this.invoice.status] || '';
      },
      clientOptions() {
        return [{ value: 0, label: 'Choose a client' }, ...this.clients.map((c) => ({ value: c.id, label: labelOf(c, this.clientLabelMap) }))];
      },
      // A namesake is written by its label in the draft, which is live
      // (system_3 #12393 rulings 1-3 and 7), worked out from the book each
      // time it is drawn.
      clientLabelMap() {
        return clientLabels(this.clients);
      },
      // The issued view shows the client as frozen at issue, which the server
      // sends as client_name (what the PDF prints); a later rename of the
      // client must not change it. The live list is only a fallback.
      clientName() {
        if (this.detail && this.detail.client_name) return this.detail.client_name;
        const c = this.clients.find((x) => x.id === this.invoice.client_id);
        return c ? c.name : '—';
      },
      // The client picked in the draft form (not yet saved) has no address.
      chosenClientHasNoAddress() {
        const c = this.clients.find((x) => x.id === this.form.client_id);
        return !!c && !(c.address || '').trim();
      },
      // As aspirant-server's nonEmptyLines (invoicing_pdf/document.go), which
      // builds the printed recipient block from the same field.
      chosenClientAddressLines() {
        const c = this.clients.find((x) => x.id === this.form.client_id);
        if (!c) return [];
        return String(c.address || '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
      },
      // The name alone: the two no-address sentences stand under the
      // "Client" select, which already carries the label (ruling 3).
      chosenClientName() {
        const c = this.clients.find((x) => x.id === this.form.client_id);
        return c ? c.name : '';
      },
      // The review run's title names the draft's client by its label, so two
      // drafts for two namesakes have two titles (ruling 3).
      chosenClientLabel() {
        return labelOf(this.clients.find((x) => x.id === this.form.client_id), this.clientLabelMap);
      },
      draftCurrency() {
        return (this.invoice && this.invoice.currency) || 'EUR';
      },
      // With VAT charged, a draft is priced from what was received: the
      // price holds its VAT (aspirant-server #12261). As a
      // Kleinunternehmerin there is no tax to be inside.
      priceLabel() {
        // No-break spaces keep the bracket whole: a phone's narrow column
        // wraps it as "Unit price" over "(€, incl. VAT)".
        return this.kleinunternehmer ? 'Unit price (€)' : 'Unit price (€,\u00a0incl.\u00a0VAT)';
      },
      priceHint() {
        return this.kleinunternehmer ? this.hints.unitPrice : this.hints.unitPriceGross;
      },
      // The draft's gross as the server computes it (aspirant-server
      // recomputeTotals): each line rounds q×p/1000, and the lines are what
      // was received, so their sum is the gross with or without VAT; the VAT
      // is the share inside it. Read from the form, so it follows unsaved
      // edits. A line that is not yet a number counts for nothing (issuing
      // refuses it anyway).
      draftGrossCents() {
        let gross = 0;
        for (const line of this.form.lines) {
          const q = amountValue(line.quantity, 'quantity');
          const p = amountValue(line.price, 'money');
          if (q !== null && p !== null) gross += Math.round((q * p) / 1000);
        }
        return gross;
      },
      // §33 UStDV, as aspirant-server's InvoiceNeedsRecipientAddress: above
      // 250 € gross, or in any other currency, the address is required.
      addressNeeded() {
        if (!this.chosenClientHasNoAddress) return false;
        if (this.draftCurrency !== 'EUR') return true;
        return this.draftGrossCents !== null && this.draftGrossCents > KLEINBETRAG_LIMIT_CENTS;
      },
      // What issuing still needs, per field of this dialog (system_3 #12274
      // rulings 1 to 4, review point 3). Only these stop a press before it
      // is sent; the profile and the client's address come from lists loaded
      // with the page, and the server's refusal words those.
      needed() {
        const f = this.form;
        let client = '';
        if (!f.client_id) {
          client = 'Needed to issue: choose the client.';
          const named = new Set(((this.detail && this.detail.payments) || []).map((p) => p.client_id).filter(Boolean));
          if (named.size > 1) client += ` The ${this.detail.payments.length} payments name different clients.`;
        }
        const from = String(f.service_date_from || '').trim();
        const to = String(f.service_date_to || '').trim();
        let date = '';
        if (!from) date = 'Needed to issue: the day the work was done.';
        else if (to && to < from) date = '“Service until” is before “Service date (from)”.';
        else if ((to || from) > formatBerlinDay(new Date().toISOString())) date = 'After today: it can be issued from that day.';
        const lines = f.lines.map((line) => {
          const q = amountValue(line.quantity, 'quantity');
          const p = amountValue(line.price, 'money');
          return { description: !String(line.description || '').trim(), quantity: !(q > 0), price: !(p > 0) };
        });
        const any = !!client || !!date || !lines.length || lines.some((l) => l.description || l.quantity || l.price);
        return { client, date, dateBlocks: !!date, lines, any };
      },
      // Every line, and the rate, read as numbers: only then is a total or a
      // difference drawn (review point 5).
      figuresReadable() {
        const lines = this.form.lines.every((l) => amountValue(l.quantity, 'quantity') !== null && amountValue(l.price, 'money') !== null);
        return lines && (this.kleinunternehmer || rateBpFromPercent(this.form.vat_percent) !== null);
      },
      draftTotals() {
        if (!this.figuresReadable || !this.form.lines.length) return null;
        const gross = this.draftGrossCents;
        if (this.kleinunternehmer) return { gross, net: gross, vat: 0 };
        const vat = vatShareOfGross(gross, rateBpFromPercent(this.form.vat_percent));
        return { gross, net: gross - vat, vat, ratePercent: String(this.form.vat_percent).trim() };
      },
      // The payments the draft covers once saved: the server's, less those
      // ze took off (system_3 #12318 review point 8).
      coveredPayments() {
        const off = new Set((this.form && this.form.taken_off) || []);
        return this.detail.payments.filter((p) => !off.has(p.id));
      },
      // A sum and a comparison only when every covered payment is in the
      // draft's currency (review point 6).
      mixedPaymentCurrencies() {
        return this.coveredPayments.some((p) => p.currency !== this.draftCurrency);
      },
      // Kept, not the payments' amounts (system_3 #12350 ruling 10): what a
      // refund or reversal took back is not to be invoiced. The covers lines
      // keep each payment's amount.
      paymentsSumCents() {
        return this.coveredPayments.reduce((n, p) => n + this.keptOf(p), 0);
      },
      // Each payment's stored rows, once read; none before, so nothing is
      // said and every payment keeps its amount until they arrive.
      followers() {
        return this.refundRowsRead === 'ok' ? rowsByPayment(this.refundRows) : new Map();
      },
      // Ruling 4: what an empty draft can do. "Restore" is named only when a
      // removed payment would go back on it (the server's
      // restorable_payment_ids), with the button as Transactions shows it.
      noPaymentLine() {
        const first = 'This draft covers no payment, so it cannot be issued.';
        const back = (this.detail && this.detail.restorable_payment_ids) || [];
        if (back.length && this.removedRowCount) {
          const what = back.length === 1 ? 'its payment' : 'its payments';
          return `${first} Restore ${what} under Transactions, “${showRemovedLabel(this.removedRowCount)}”, or delete the draft.`;
        }
        return `${first} Delete the draft.`;
      },
      coversHead() {
        const ps = this.coveredPayments;
        if (!ps.length) return 'Covers no payment.';
        if (ps.length === 1) return `Covers 1 payment: ${this.paymentLine(ps[0])}`;
        if (this.mixedPaymentCurrencies) return `Covers ${ps.length} payments:`;
        return `Covers ${ps.length} payments, ${formatMoney(this.paymentsSumCents, this.draftCurrency)} in all:`;
      },
      difference() {
        if (!this.draftTotals || !this.coveredPayments.length || this.mixedPaymentCurrencies) return '';
        if (this.draftTotals.gross === this.paymentsSumCents) return '';
        return `The total (${formatMoney(this.draftTotals.gross, this.draftCurrency)}) differs from the payments it covers (${formatMoney(this.paymentsSumCents, this.draftCurrency)}).`;
      },
      // The server's own mismatch warning gives way to the line above, which
      // follows the form; any other warning still shows.
      otherWarnings() {
        return this.detail.warnings.filter((w) => !String(w).startsWith('total_mismatch'));
      },
      // The address note follows the buttons on screen (ruling 4): a review
      // has no Save draft.
      addressStep() {
        return this.reviewing ? 'Press Later to keep this draft, then add the address under Clients.' : 'Save the draft, then add it under Clients.';
      },
      acceptLabel() {
        if (this.acceptArmed) return 'Issue now';
        return this.footerDifference ? 'Accept with this difference' : 'Accept';
      },
      serviceLabel() {
        const from = writtenDay(this.invoice.service_date_from);
        const to = writtenDay(this.invoice.service_date_to);
        return to && to !== from ? `${from} – ${to}` : from;
      },
      pdfUrl() {
        return invoicePdfUrl(this.invoice.id);
      },
      // A cancelled invoice downloads with "STORNIERT am …" across every
      // page, and the button says so (system_3 #12267).
      // "Download PDF", or the chosen format (§3.159 Decision 2); a
      // cancelled invoice's file is the marked copy in any format.
      downloadLabel() {
        const what = `Download ${formatLabel(this.pdfChoice.format)}`;
        return this.invoice.status === 'cancelled' ? `${what} (marked cancelled)` : what;
      },
      pictureChosen() {
        return !!wireOf(this.pdfChoice);
      },
      pictureCaption() {
        return captionTail(this.pdfChoice);
      },
      pdfErrorText() {
        return this.markFailed ? 'The marked copy could not be made.' : this.pictureError;
      },
    },
    watch: {
      // A new Format or Size clears what was said about the last file
      // (#13293; #12298 ruling 4).
      pdfChoice() {
        this.pictureError = '';
        this.markFailed = false;
      },
      // A line goes when what it speaks about changes (system_3 #12298
      // ruling 4): a line's when its refused field does or it is removed,
      // the footer's at any change. Any change also disarms Accept: the
      // press confirmed what was on screen then (system_3 #12313 review
      // point 3).
      form: {
        deep: true,
        handler(form) {
          this.error = '';
          this.acceptArmed = false;
          this.confirmingIssue = false;
          this.confirmingDelete = false;
          const lines = new Map(form.lines.map((l) => [l.key, l]));
          for (const [key, e] of Object.entries(this.lineErrors)) {
            const line = lines.get(Number(key)) || lines.get(key);
            if (!line || line[e.part] !== e.value) delete this.lineErrors[key];
          }
        },
      },
      'form.vat_percent'() {
        this.fieldErrors.vat = '';
      },
      cancelReason() {
        this.fieldErrors.cancelReason = '';
        this.error = '';
      },
      // On a phone the confirmation sits below the fold while the button that
      // asked for it is in the footer.
      confirmingIssue(on) {
        if (!on) this.issueArm.disarm();
        if (on) this.$nextTick(() => this.$refs.confirm && this.$refs.confirm.scrollIntoView({ block: 'nearest' }));
      },
      // Same problem, the cancel (Storno) side: "Cancel invoice (Storno)…"
      // reveals the reason box above the PDF preview, Payments covered and
      // History, which a wide screen scrolls past (operator ask, #9926-A5,
      // c61362). Scroll it into view and focus the textarea so the click
      // reads as having done something, for a mouse and a keyboard user alike.
      confirmingDelete(on) {
        if (!on) this.deleteArm.disarm();
      },
      acceptArmed(on) {
        if (!on) this.acceptArm.disarm();
      },
      cancelling(on) {
        if (!on) this.cancelWait.disarm();
        if (on) {
          this.$nextTick(() => {
            if (this.$refs.cancelStep) this.$refs.cancelStep.scrollIntoView({ block: 'nearest' });
            if (this.$refs.cancelReasonInput) this.$refs.cancelReasonInput.focus();
          });
        }
      },
      open: {
        immediate: true,
        handler(isOpen) {
          // Opened from closed, the dialog starts empty, in its loading state
          // (system_3 #12320 ruling 2 as review point 1 amends it).
          if (isOpen) this.load({ fresh: true });
          else this.dropReads();
        },
      },
      // A review moves to the next draft while the dialog stays open. Declared
      // after `open`, so opening on a new id loads once, not twice.
      invoiceId(id) {
        if (this.open && id !== this.loadingId) this.load();
      },
    },
    methods: {
      // Whether the write running now is the one this button started.
      pressedNow(ref) {
        return this.busy && this.running === ref;
      },
      formatBerlinDay,
      writtenBerlinDay,
      formatDay,
      writtenDay,
      formatMoney,
      paymentSummary,
      decimalFromMinor,
      // `fresh`: the dialog was just opened from closed. Anything else (a
      // review moving on, or Try again) passes nothing; Try again passes its
      // click event, which is not `{ fresh: true }`.
      async load(opts) {
        const fresh = !!(opts && opts.fresh === true);
        this.clearPreview();
        // Moving on inside a review keeps the draft just decided on screen
        // until the next one arrives: with the form taken away in between, the
        // footer was replaced under the button that had focus, and a keyboard
        // user was left outside the dialog (Escape no longer closed it). A
        // dialog opened from closed never keeps what it showed before: that
        // was another invoice (system_3 #12320).
        const keep = !fresh && this.reviewing && !!this.detail && !!this.invoiceId;
        if (!keep) this.detail = null;
        this.switching = keep;
        this.loadError = false;
        this.error = '';
        this.fieldErrors = { vat: '', cancelReason: '' };
        this.lineErrors = {};
        this.confirmingIssue = false;
        this.confirmingDelete = false;
        this.acceptArmed = false;
        this.cancelling = false;
        this.cancelReason = '';
        const id = this.invoiceId;
        this.loadingId = id;
        const current = this.detailRead.start();
        if (!id) return;
        try {
          const detail = await getInvoice(id);
          // The review moved on, the dialog closed, or a newer read of the
          // same invoice was sent while this was in flight: the answer is not
          // for what is on screen (system_3 #12320 rulings 1 and 3).
          if (!current()) return;
          this.setDetail(detail);
          this.switching = false;
          // The next draft's Accept, Reject and Later stand where the last
          // press landed, so they wait (§3.173 Decision 6): Accept issues in
          // one press, and a double tap must not issue two invoices.
          if (keep) {
            this.reviewWait.arm(null, { watch: false });
            this.$nextTick(() => this.holdFocus());
          }
        } catch (err) {
          if (!current()) return;
          this.detail = null;
          this.switching = false;
          this.loadError = true;
        }
      },
      setDetail(detail) {
        this.detail = detail;
        this.markFailed = false;
        this.pictureError = '';
        this.loadHistory(detail.invoice.id);
        if (detail.invoice.status !== 'draft') this.loadPreview(detail.invoice.id);
        const inv = detail.invoice;
        this.form = {
          client_id: inv.client_id || 0,
          service_date_from: formatDay(inv.service_date_from),
          service_date_to: formatDay(inv.service_date_to),
          vat_percent: percentFromBp(inv.vat_rate_bp || 0),
          lines: detail.line_items.map((it) => ({
            key: ++lineKey,
            description: it.description,
            quantity: showAmount(it.quantity_milli, 'quantity'),
            price: showAmount(it.unit_price_cents, 'money'),
          })),
          taken_off: [],
        };
        // A count still on its way is another detail's.
        this.removedCountRead.cancel();
        this.removedRowCount = null;
        if (inv.status === 'draft' && !detail.payments.length && (detail.restorable_payment_ids || []).length) this.loadRemovedRowCount();
        // What is on screen now is what the server holds: after a load, a
        // save, an issue, a cancel, and for each draft of a review.
        this.takeUnsentBaseline();
        this.$nextTick(() => this.settleFooter());
      },
      // The footer takes the difference as it stands once ze leaves a field.
      settleFooter() {
        if (!this.detail || !this.isDraft) return;
        const now = this.difference;
        if (now !== this.footerDifference) {
          this.footerDifference = now;
          this.acceptArmed = false;
        }
      },
      // A press over a draft that misses something it needs sends nothing and
      // takes focus to the first such field (ruling 2), the client, the date,
      // a line's field, or Add line, in the order they stand.
      focusNeeded() {
        if (!this.needed.any) return false;
        const root = this.$refs.editor;
        // The field itself, never the "?" beside its label, which is a button
        // too: an input, the select's trigger, or Add line.
        const el = root && root.querySelector('[data-needed] input, [data-needed] [role="combobox"], [data-needed] [data-test="draft-add-line"]');
        if (el) {
          el.focus();
          el.scrollIntoView({ block: 'nearest' });
        }
        return true;
      },
      keptOf(p) {
        return keptCents(p, this.followers.get(p.id));
      },
      // Ruling 7's line for a covered payment, '' when no row takes money
      // back.
      followsLine(p) {
        const rows = this.followers.get(p.id);
        return rows ? refundPaymentLine(p, rows) : '';
      },
      paymentLine(p) {
        const amount = formatMoney(p.gross_cents, p.currency);
        const payer = paymentParts(p).who;
        // A payment keeps the reference it is named by elsewhere (system_3
        // #12257), labelled with where ze can look it up: "PayPal 9AB…" or
        // "N26 a1b2…" (design_agent c77367). A source with no label shows
        // the reference bare. An id the server made up is never shown.
        const ref = shownReference(p);
        const where = SOURCE_LABELS[p.source];
        const named = ref ? ` (${where ? `${where} ${ref}` : ref})` : '';
        return `${payer ? `${amount} from ${payer}` : amount}${named}, ${writtenDay(p.paid_on)}`;
      },
      // The save before an issue, with the quantity bound in its own words.
      async saveDraft(id) {
        try {
          return await updateDraft(id, this.buildPatch());
        } catch (err) {
          const text = saveRefusalText(err);
          throw text ? new Error(text) : err;
        }
      },
      // The issue call, its refusal in the app's words (never the server's).
      async issueDraft(id) {
        try {
          return await issueInvoice(id);
        } catch (err) {
          throw new Error(issueRefusalText(err));
        }
      },
      armIssue(event) {
        if (this.focusNeeded()) return;
        this.confirmingIssue = true;
        this.issueArm.arm(event, { button: () => this.$refs.issueButton });
      },
      // "Cancel invoice (Storno)…" opens the step; "Cancel this invoice"
      // then stands where that press landed, so it waits.
      startCancel() {
        this.cancelling = true;
        this.cancelWait.arm(null, { watch: false });
      },
      // What Save or Cancel would send that the server does not hold,
      // normalised: a field typed and put back is equal again. A draft's
      // fields; on an issued invoice, the cancel reason once its step is open.
      unsentValue() {
        if (!this.detail) return null;
        const reason = this.cancelling ? this.cancelReason.trim() : '';
        if (!this.isDraft) return { reason };
        const f = this.form;
        return {
          reason,
          client_id: f.client_id || 0,
          from: String(f.service_date_from || '').trim(),
          to: String(f.service_date_to || '').trim(),
          vat: this.kleinunternehmer ? '' : String(f.vat_percent || '').trim(),
          lines: f.lines.map((l) => [String(l.description || '').trim(), String(l.quantity || '').trim(), String(l.price || '').trim()]),
          taken_off: [...(f.taken_off || [])].sort((a, b) => a - b),
        };
      },
      // Staged, like every other change in the dialog (§3.128 Decision 4).
      // The pressed button goes with its line, so focus moves to the Take off
      // now in its place (or the one above it); with the list gone, to the
      // head that names the one left. Left to the browser it would fall out
      // of the dialog, which then no longer hears Escape.
      takeOff(id) {
        if (this.coveredPayments.length < 2) return;
        const at = this.coveredPayments.findIndex((p) => p.id === id);
        this.form.taken_off = [...this.form.taken_off, id];
        this.$nextTick(() => {
          this.settleFooter();
          const editor = this.$refs.editor;
          const buttons = editor ? [...editor.querySelectorAll('[data-test="draft-take-off"]')] : [];
          const next = buttons[Math.min(at, buttons.length - 1)] || this.$refs.coversHead;
          if (next) next.focus({ preventScroll: true });
        });
      },
      // The count Transactions' "Show N removed transactions" names: removed
      // payments and expenses, read as that page reads them. A failed read
      // leaves the line without the way back.
      // Only the newest read's count is used, even for the same invoice
      // (system_3 #13701, #12320 review point 2).
      async loadRemovedRowCount() {
        const current = this.removedCountRead.start();
        const [p, e] = await Promise.allSettled([listRemovedPayments(), listRemovedExpenses()]);
        if (!current()) return;
        if (p.status !== 'fulfilled' || e.status !== 'fulfilled') return;
        this.removedRowCount = p.value.filter((r) => r.removed_at).length + e.value.filter((r) => r.removed_at).length;
      },
      // Esc, the scrim, the corner ✕, Close and Back: each asks first when
      // something is unsent (§3.166).
      onOpenChange(value) {
        if (value) return;
        this.unsentExit = 'close';
        this.requestClose();
      },
      // A review's Next passes over this invoice without saving, so it asks
      // too, and a discard moves on rather than closing.
      requestNext() {
        this.unsentExit = 'next';
        this.requestClose();
      },
      closeNow() {
        const exit = this.unsentExit;
        this.unsentExit = 'close';
        if (exit === 'next') this.$emit('reviewed', 'later');
        else this.$emit('update:open', false);
      },
      // "Keep editing" after an armed issue or cancel step leaves the step as
      // it is: the reason typed is the thing being kept.
      unsentKeptEditing() {
        this.unsentExit = 'close';
      },
      // The stored PDF is served as an attachment (a download), so the
      // preview fetches it and shows a blob: URL, which browsers render
      // inline. Phones get only the download link.
      async loadPreview(id) {
        this.clearPreview();
        const current = this.previewRead.start();
        if (this.narrow) return;
        try {
          const res = await axios.get(invoicePdfUrl(id), { responseType: 'blob' });
          // Another invoice's PDF, or this one's overtaken, is not shown.
          if (!current()) return;
          this.previewUrl = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
        } catch (err) {
          if (!current()) return;
          this.previewUrl = '';
          if (this.invoice.status === 'cancelled') this.markFailed = true;
        }
      },
      // An issued invoice's link opens the stored file as it is. A cancelled
      // one is fetched here first, so that when the server cannot make the
      // marked copy the dialog says so instead of a new tab showing an error.
      async onDownload(event) {
        if (this.invoice.status !== 'cancelled') return;
        event.preventDefault();
        this.markFailed = false;
        try {
          const res = await axios.get(invoicePdfUrl(this.invoice.id), { responseType: 'blob' });
          const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = attachmentName(res.headers) || `Rechnung-${this.invoice.invoice_number}-storniert.pdf`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 0);
        } catch (err) {
          this.markFailed = true;
        }
      },
      // A picture format (#13293): the same PDF the link gives (for a
      // cancelled invoice the marked copy), made into pictures by the
      // server. A refusal is said under the button; focus stays on it.
      async downloadPicture() {
        if (this.pictureDownloading) return;
        this.pictureDownloading = true;
        this.pictureError = '';
        this.markFailed = false;
        const cancelled = this.invoice.status === 'cancelled';
        try {
          let res;
          try {
            res = await axios.get(invoicePdfUrl(this.invoice.id), { responseType: 'blob' });
          } catch {
            if (cancelled) this.markFailed = true;
            else this.pictureError = 'The PDF could not be read. Try again.';
            return;
          }
          const name = attachmentName(res.headers) || `Rechnung-${this.invoice.invoice_number}${cancelled ? '-storniert' : ''}.pdf`;
          try {
            saveBlob(await exportImage(res.data, this.pdfChoice), fileNameFor(name, this.pdfChoice));
          } catch (err) {
            this.pictureError = refusalOf(errorOf(err), { form: 'export' }).text;
          }
        } finally {
          this.pictureDownloading = false;
          const b = this.$refs.pictureButton;
          const el = b && (b.$el || b);
          if (el && document.activeElement === document.body && typeof el.focus === 'function') el.focus();
        }
      },
      clearPreview() {
        if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
        this.previewUrl = '';
      },
      // A closed dialog takes no answer from a read sent while it was open.
      dropReads() {
        this.detailRead.cancel();
        this.previewRead.cancel();
        this.historyRead.cancel();
        this.removedCountRead.cancel();
      },
      async loadHistory(id) {
        this.historyError = '';
        const current = this.historyRead.start();
        try {
          const history = await listAuditEvents('invoice', id);
          if (!current()) return;
          this.history = history;
        } catch (err) {
          if (!current()) return;
          this.historyError = 'The history could not be loaded.';
        }
      },
      actionLabel(a) {
        return { create: 'Draft created', update: 'Draft edited', issue: 'Issued', cancel: 'Cancelled (Storno)', delete: 'Draft deleted' }[a] || a;
      },
      formatTime(iso) {
        if (!iso) return '';
        return String(iso).replace('T', ' ').slice(0, 16) + ' UTC';
      },
      captioned(i) {
        return i === 0 || this.narrow;
      },
      addLine() {
        this.form.lines.push({ key: ++lineKey, description: '', quantity: '1', price: '' });
      },
      lineTotalLabel(line) {
        const q = amountValue(line.quantity, 'quantity');
        const p = amountValue(line.price, 'money');
        if (q === null || p === null) return '—';
        return formatMoney(Math.round((q * p) / 1000), this.invoice.currency);
      },
      buildPatch() {
        const lines = [];
        for (const [i, line] of this.form.lines.entries()) {
          // Each field's own reason, named, since a row has one refusal line
          // and no caption below line 1; the Quantity first when both fail
          // (system_3 #12311, design ack c84933 point 2).
          const q = readAmount(line.quantity, 'quantity');
          const p = readAmount(line.price, 'money');
          if (q.refusal || p.refusal) {
            const quantity = !!q.refusal;
            throw refusalAt({
              line: line.key,
              part: quantity ? 'quantity' : 'price',
              value: quantity ? line.quantity : line.price,
              text: `Line ${i + 1}, ${quantity ? 'quantity' : 'unit price'}: ${quantity ? q.refusal : p.refusal}`,
            });
          }
          lines.push({ description: line.description, quantity_milli: q.value, unit_price_cents: p.value });
        }
        const patch = {
          client_id: this.form.client_id || null,
          service_date_from: this.form.service_date_from || null,
          service_date_to: this.form.service_date_to || null,
          line_items: lines,
        };
        if (this.form.taken_off && this.form.taken_off.length) patch.payment_ids = this.coveredPayments.map((p) => p.id);
        if (!this.kleinunternehmer) {
          const bp = rateBpFromPercent(this.form.vat_percent);
          if (bp === null) throw refusalAt({ field: 'vat', text: 'Enter the VAT rate as a number, for example 19.' });
          patch.vat_rate_bp = bp;
        }
        return patch;
      },
      // `pressed` is the ref of the button that ran it, where focus goes
      // back after a refusal that names no field (system_3 #12298 ruling 3).
      // In a review focus stays with the dialog instead; see holdFocus.
      // A press that lands while a write of this dialog is still in flight is
      // dropped here, whatever the buttons look like (system_3 #12322 ruling
      // 3): a second write must never start beside the first.
      async run(action, pressed) {
        if (this.busy) return;
        this.busy = true;
        this.running = pressed || '';
        this.error = '';
        // The pressed button is about to be disabled; see holdFocus.
        if (this.reviewing) this.$nextTick(() => this.holdFocus());
        try {
          await action();
          this.$emit('changed');
        } catch (err) {
          this.refuse(err, pressed);
        } finally {
          this.busy = false;
          this.running = '';
        }
      },
      refuse(err, pressed) {
        const at = err && err.refusal;
        if (at && at.line !== undefined) {
          this.lineErrors = { ...this.lineErrors, [at.line]: { text: at.text, part: at.part, value: at.value } };
          focusAfterRefusal(this, `line-${at.line}-${at.part}`);
          return;
        }
        if (at && at.field) {
          this.fieldErrors[at.field] = at.text;
          focusAfterRefusal(this, at.field === 'vat' ? 'vat' : 'cancelReasonInput');
          return;
        }
        if (err && err.response) {
          // The server's refusal of a save, in zir words, at the line and
          // field it names (system_3 #12300): `item` is the 1-based line, in
          // the order buildPatch sent them.
          const answer = errorOf(err);
          const r = refusalOf(answer, { form: 'draft' });
          const line = answer.item ? this.form.lines[answer.item - 1] : null;
          const part = ownEntry(LINE_PARTS, answer.field);
          if (line && part) {
            const value = part === 'quantity' ? line.quantity : line.price;
            this.lineErrors = { ...this.lineErrors, [line.key]: { text: r.text, part, value } };
            focusAfterRefusal(this, `line-${line.key}-${part}`);
            return;
          }
          if (answer.field === 'vat_rate_bp' && !this.kleinunternehmer) {
            this.fieldErrors.vat = r.text;
            focusAfterRefusal(this, 'vat');
            return;
          }
          // The issue and cancel refusals are worded by #12274; until a
          // code has a line here, its own sentence stays.
          // A code with no line of its own keeps the server's sentence, with
          // no row id in it (#12322 ruling 4).
          this.error = r.known ? r.text : withoutRowIds(answer.message, { id: this.invoice.id, number: this.invoice.invoice_number });
        } else {
          this.error = (err && err.toString().replace(/^Error: /, '')) || '';
        }
        if (!this.reviewing && pressed) focusAfterRefusal(this, pressed);
      },
      // Whether a line's field carries its line's refusal: marks the field.
      lineRefused(line, part) {
        const e = this.lineErrors[line.key];
        return !!e && e.part === part;
      },
      save() {
        return this.run(async () => {
          this.setDetail(await this.saveDraft(this.invoice.id));
          this.close(false);
        }, 'saveButton');
      },
      issue(event) {
        if (!this.issueArm.answers(event)) return;
        if (this.focusNeeded()) return;
        this.issueArm.disarm();
        return this.run(async () => {
          // Save first so the server issues exactly what is on screen.
          this.setDetail(await this.saveDraft(this.invoice.id));
          this.setDetail(await this.issueDraft(this.invoice.id));
          this.confirmingIssue = false;
        }, 'issueButton');
      },
      remove(event) {
        if (!this.confirmingDelete) {
          this.confirmingDelete = true;
          this.deleteArm.arm(event, { button: () => this.$refs.deleteButton });
          return;
        }
        if (!this.deleteArm.answers(event)) return;
        this.deleteArm.disarm();
        // Ze has just confirmed the loss, so no "Close without saving?"
        // follows: close(false) leaves without asking. A refusal disarms.
        return this.run(async () => {
          await deleteDraft(this.invoice.id);
          this.$emit('deleted', { id: this.invoice.id, payments: this.detail.payments.length });
          this.close(false);
        }, 'deleteButton').then(() => {
          this.confirmingDelete = false;
        });
      },
      // A button that is disabled while its action runs loses focus to the
      // page (the browser's focus fixup), and the dialog then no longer hears
      // Escape or Tab. After each review step focus goes back to the dialog
      // itself, never to Accept: a second press of Enter must not issue the
      // next invoice. A screen reader then reads the new "Invoice x / y".
      holdFocus() {
        const panel = this.$refs.editor && this.$refs.editor.closest('[role="dialog"]');
        if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
      },
      // The three review outcomes. Each saves or removes exactly what is on
      // screen, then tells the page, which opens the next draft. A refusal
      // (run shows it) leaves this draft open to be fixed.
      accept(event) {
        if (!this.reviewWait.answers(event)) return;
        if (this.focusNeeded()) return;
        // With a difference showing, Accept takes two presses (ruling 7):
        // the first arms it, and a second that comes as part of a double tap
        // is not taken. The press's own time stamp, not the wall clock,
        // which a frozen test clock would stop.
        this.settleFooter();
        if (this.footerDifference) {
          if (!this.acceptArmed) {
            this.acceptArmed = true;
            this.acceptArm.arm(event);
            return;
          }
          if (!this.acceptArm.answers(event)) return;
        }
        this.acceptArmed = false;
        return this.run(async () => {
          const id = this.invoice.id;
          await this.saveDraft(id);
          await this.issueDraft(id);
          // Decided: the draft stays on screen while the next one loads, and
          // must not ask (system_3 #11670).
          this.takeUnsentBaseline();
          this.$emit('reviewed', 'accepted');
        });
      },
      reject(event) {
        if (!this.reviewWait.answers(event)) return;
        return this.run(async () => {
          await deleteDraft(this.invoice.id);
          this.takeUnsentBaseline();
          this.$emit('reviewed', 'rejected');
        });
      },
      later(event) {
        if (!this.reviewWait.answers(event)) return;
        return this.run(async () => {
          await this.saveDraft(this.invoice.id);
          this.takeUnsentBaseline();
          this.$emit('reviewed', 'later');
        });
      },
      cancel(event) {
        if (!this.cancelWait.answers(event)) return;
        if (!this.cancelReason.trim()) {
          this.refuse(refusalAt({ field: 'cancelReason', text: 'Give a reason for the cancellation.' }));
          return;
        }
        return this.run(async () => {
          this.setDetail(await cancelInvoice(this.invoice.id, this.cancelReason.trim()));
          this.cancelling = false;
          // The reason is sent; the step is closed.
          this.takeUnsentBaseline();
        }, 'cancelConfirmButton');
      },
      close(value) {
        if (value === false || value === undefined) this.$emit('update:open', false);
      },
    },
  };
</script>

<style scoped>
  .editor {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }

  .review-footer {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    width: 100%;
  }

  .review-footer__refusal {
    overflow-wrap: anywhere;
  }

  .line__error {
    grid-column: 1 / -1;
  }

  .review-actions {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    width: 100%;
  }

  .review-actions__reject {
    margin-right: auto;
  }

  /* system_3 #12928 (design ack c83535): below 640px, while a difference
     shows, Accept takes the first row on its own, full width, and a label
     that still needs a second line wraps inside the button (§3.115). Reject
     and Later keep their places in the row below. */
  @media (max-width: 640px) {
    .review-actions--difference {
      flex-wrap: wrap;
    }

    .review-actions--difference .review-actions__accept {
      order: -1;
      flex: 1 0 100%;
      white-space: normal;
      line-height: 1.25;
      text-align: center;
    }
  }

  /* Draft header (#8399 spec §5.1): wide, an auto-fit grid; phone, the client
     and VAT rate full width with the two dates side by side. */
  .row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: var(--space-md);
    align-items: end;
  }

  /* Under the Client select, in the select's own column and so no wider
     than it, one grid row down. The row's gap is a field's distance from the
     next field; the address belongs to the select, so it sits closer. */
  .row__address {
    grid-column: 1;
    grid-row: 2;
    align-self: start;
    display: flex;
    flex-direction: column;
    min-width: 0;
    margin-top: calc(var(--space-xs) - var(--space-md));
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .row__address-caption {
    margin-bottom: var(--space-2xs);
  }

  .row__address-change {
    margin-top: var(--space-2xs);
  }

  .full-select :deep(.select) {
    display: flex;
    width: 100%;
  }

  .full-select :deep(.select__trigger) {
    min-width: 0;
  }

  /* Holds one AspDateInput, which sizes its own label and text. */
  .date-field {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  /* A label row with its hint (#10032): the row is the hint's containing
     block (DS AspLabelHint's layout contract). */
  .fact-label {
    position: relative;
    display: flex;
    align-items: center;
  }

  .lines {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    align-items: flex-start;
  }

  /* Each line is its own grid, so every column has a width that does not
     depend on the line's content; the inputs then stack in straight columns. */
  .line {
    display: grid;
    grid-template-columns: minmax(0, 3fr) minmax(0, 1fr) minmax(0, 1.2fr) 7rem 5rem;
    gap: var(--space-sm);
    align-items: end;
    width: 100%;
  }

  .line__desc,
  .line__num {
    min-width: 0;
  }

  .line__total {
    padding-bottom: var(--space-xs);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  .line__remove {
    justify-self: end;
  }

  /* Above the phone layout a line reads across: the three inputs level with
     each other, the total and Remove beside them (system_3 #11508, Design ack
     c71195; operator c70806 on #10985). The row aligned to its bottom edge
     before, so the "Save as a suggestion on this device" link under
     Description lifted that input one line above the other two. Aligned to
     the top, the link hangs under its own field and moves nothing. */
  @media (min-width: 641px) {
    .line {
      /* Quantity and Unit price never get narrower than their captions,
         measured at the field's caption size: "Quantity" 56px; "Unit price
         (€)" 98px plus its 18px hint and the gap. At the narrowest desktop
         dialog (641px wide) Description is then 161px, still the widest. */
      grid-template-columns: minmax(0, 3fr) minmax(4.25rem, 1fr) minmax(7.75rem, 1.2fr) 7rem 5rem;
      align-items: start;
      /* The caption block above an input, as AspInput lays it out: one line
         of caption text and the gap under it. None on a line without
         captions. */
      --line-caption: 0px;
      /* AspInput's control height (its --asp-input-height). */
      --line-control: 2.125rem;
    }

    .line--captioned {
      --line-caption: calc(var(--text-sm) * 1.3 + var(--space-2xs));
    }

    /* One line per caption, so the three inputs start level. */
    .line :deep(.field__label) {
      white-space: nowrap;
    }

    /* The total and Remove take the input's height and centre in it, on the
       inputs' line whether or not the line has captions. */
    .line__total,
    .line__remove {
      display: flex;
      align-items: center;
      height: var(--line-control);
      margin-top: var(--line-caption);
    }

    .line__total {
      justify-content: flex-end;
      padding-bottom: 0;
    }
  }

  @media (max-width: 640px) {
    .row {
      grid-template-columns: 1fr 1fr;
    }

    .row__client,
    .row__vat,
    .row__address {
      grid-column: 1 / -1;
    }

    /* Each line is a bordered block: description, then quantity | price,
       then the total at the left and Remove at the right. */
    .line {
      grid-template-columns: 1fr 1fr;
      gap: var(--space-xs) var(--space-sm);
      padding: var(--space-sm) var(--space-md);
      border: 1px solid var(--border-subtle, currentColor);
      border-radius: var(--radius-lg);
    }

    .line__desc {
      grid-column: 1 / -1;
    }

    .line__total {
      padding-bottom: 0;
      align-self: center;
      text-align: left;
      font-weight: var(--font-weight-bold);
    }

    .line__remove {
      justify-self: end;
    }

    .lines {
      align-items: stretch;
    }

    .line__add {
      width: 100%;
    }
  }

  /* The wrapper only carries the mark for focus; the button keeps its own
     place in the lines' layout. */
  .line__add-wrap {
    display: contents;
  }

  .covers {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    overflow-wrap: anywhere;
  }

  .covers p {
    margin: 0;
  }

  .covers__list {
    margin: 0;
    padding-left: var(--space-lg);
  }

  .covers__take-off {
    margin-left: var(--space-xs);
  }

  /* Ruling 7's line, under the payment's own (system_3 #12350). */
  .follows {
    display: block;
  }

  /* Where focus lands once the last Take off is gone: read, not pressed. */
  .covers__head:focus-visible {
    outline: none;
  }

  @media (max-width: 640px) {
    .covers__item .covers__take-off {
      min-height: 44px;
    }
  }

  /* A mark at a field (#12274 ruling 1): caution, not error. Nothing has
     been refused yet. The draft stands on the dialog's always-dark panel,
     so it takes the dark setter's warning text (system_3 #13540, design
     c85037): `--feedback-warning-text` is for the tinted -bg and read
     1.1:1 here in the light theme. */
  .needed {
    margin: var(--space-2xs) 0 0;
    font-size: var(--text-sm);
    color: var(--feedback-warning-text-on-dark);
  }

  .totals {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-xs) var(--space-lg);
    margin: 0;
    font-variant-numeric: tabular-nums;
  }

  .totals div {
    display: flex;
    gap: var(--space-xs);
  }

  .totals dt {
    color: var(--text-muted);
  }

  .totals dd {
    margin: 0;
  }

  .totals__gross {
    font-weight: var(--font-weight-bold);
  }

  .totals__gross dt {
    color: inherit;
  }

  .warnings,
  .error {
    margin: 0;
  }

  .confirm {
    border: 1px solid var(--brand-primary);
    border-radius: var(--radius-lg);
    padding: var(--space-sm) var(--space-md);
  }

  .confirm p {
    margin: 0;
  }

  /* The armed "Delete this draft"'s line: the footer's muted hint, as the
     dialogs' armed Remove (#12305, §3.173 Decision 8). */
  .draft-delete-effect {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  /* Issued facts: three symmetric rows of two on a phone, three columns
     wide (#8399 spec §6.1). */
  .facts {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-sm) var(--space-lg);
    margin: 0;
  }

  .facts dt {
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .statement {
    margin: 0;
    font-size: var(--text-sm);
    color: var(--text-muted);
  }

  .muted {
    color: var(--text-muted);
  }

  /* A table may be wider than its box; it scrolls inside its own box. */
  .items-wrap {
    overflow-x: auto;
    max-width: 100%;
  }

  .items {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }

  .items th,
  .items td {
    text-align: left;
    padding: var(--space-xs) var(--space-sm) var(--space-xs) 0;
    border-bottom: 1px solid var(--border-subtle);
  }

  .items .num {
    text-align: right;
    white-space: nowrap;
  }

  .text {
    white-space: pre-line;
    overflow-wrap: anywhere;
  }

  .item-blocks {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .item-block {
    display: flex;
    flex-direction: column;
    gap: var(--space-2xs);
    padding: var(--space-xs) 0;
    border-bottom: 1px solid var(--border-subtle);
  }

  .item-block__sum {
    display: flex;
    justify-content: space-between;
    gap: var(--space-sm);
    font-variant-numeric: tabular-nums;
  }

  .num {
    white-space: nowrap;
  }

  .downloads {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
  }

  /* The Format and Size row, the caption and a refusal each take the whole
     width, so the download stays where it was in its own row (#13293). */
  .downloads__format,
  .downloads__line {
    flex: 1 1 100%;
    margin: 0;
  }

  .downloads__line:not(.error) {
    font-size: var(--text-sm);
  }

  /* AspButton renders only a <button>; the PDF stays a real link (its href is
     the download), styled as AspButton secondary md, so it is as tall as the
     dialog's other buttons at every width (34px), well over §3.122 P8's 24px
     floor (system_3 #12308 row 7). */
  .link-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-xs) var(--space-md);
    font-family: var(--font-family-base);
    font-size: var(--text-base);
    font-weight: var(--font-weight-medium);
    line-height: 1;
    text-decoration: none;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-elevated);
    color: var(--text-body);
    transition: border-color var(--transition-fast), color var(--transition-fast);
  }

  .link-button:hover {
    border-color: var(--brand-primary);
    color: var(--brand-primary-hover);
  }

  .link-button:focus-visible {
    outline: none;
    box-shadow: var(--shadow-focus);
  }

  .issue-blocked {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-sm);
    font-size: var(--text-sm);
  }

  @media (max-width: 640px) {
    .facts {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .downloads {
      display: grid;
      grid-template-columns: 1fr 1fr;
    }

    .downloads > * {
      width: 100%;
    }

    .downloads__format,
    .downloads__line {
      grid-column: 1 / -1;
    }
  }

  .pdf-preview {
    width: 100%;
    height: 420px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md, 6px);
    background: #fff;
  }

  .detail-block h3 {
    margin: 0 0 var(--space-xs);
    font-size: var(--text-md, 1rem);
  }

  .detail-block ul,
  .history {
    margin: 0;
    padding-left: var(--space-lg);
  }

  .hint {
    font-size: var(--text-sm);
    margin: 0;
  }

</style>

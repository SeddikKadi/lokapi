import { BridgeObject } from ".."


export default class CreditRequest extends BridgeObject {

    get issuerWallet() { return this.parent }

    get beneficiaryWallet() {
        return {
            uri: this.jsonData.odoo.wallet_uri,
            label: this.jsonData.odoo.wallet_label || null,
            ident: this.jsonData.odoo.monujo_backend?.[1],
        }
    }

    get amount() {
        return this.jsonData.odoo.amount.toString()
    }

    get date() {
        return new Date(1000 * this.jsonData.odoo.date)
    }

    get description() {
        return ""
    }

    get related() {
        return this.jsonData.odoo.name
    }

    get backendId() {
        return this.parent.uri
    }

    get paid() {
        return this.jsonData.odoo.paid
    }

    get isTopUp() {
        return true
    }

    /** Whether the credit of this paid top-up failed. */
    get isInError(): boolean {
        return this.jsonData.odoo.state === "error"
    }

    /** Reason of the failed credit, as the admin backend recorded it. */
    get errorMessage(): string | null {
        return this.jsonData.odoo.error_message || null
    }

    /** Whether the admin backend accepts ``retry()`` for this top-up. */
    get canRetry(): boolean {
        return this.isInError && this.jsonData.odoo.retry_allowed === true
    }

    /**
     * Ask the admin backend to retry this top-up in error, as the admin
     * wallet it was listed for. The admin backend never credits twice.
     *
     * Gives the top-up as it is after the retry: in error again (with
     * its new reason), waiting for an approval, or ``null`` once credited.
     */
    public async retry(): Promise<CreditRequest | null> {
        const { credit_id } = this.jsonData.odoo
        const res = await this.parent.lccApi.$post(
            "/credit-request/retry",
            { ids: [credit_id] },
            "credit-request/0"
        )
        if (!res) {
            throw new Error("Admin backend refused to retry the top-up request")
        }
        const isThisRequest = (request: any) =>
            request.jsonData.odoo.credit_id === credit_id
        return (
            (await this.parent.getCreditRequestsInError()).find(isThisRequest) ||
            (await this.parent.getCreditRequests()).find(isThisRequest) ||
            null
        )
    }

    public async cancel() {
        // XXXvlab: yuck, there need to be a clean up and
        //   rationalisation of these backends and jsonData link
        //   madness

        const { order_id } = this.jsonData.odoo
        const res = await this.backends.odoo.$post(
            "/partner/remove-pending-topup",
            { order_id }
        )
        if (!res) {
            throw new Error(
                "Admin backend refused the removal of top-up request"
            )
        }
        return
    }

    get requester() {
        return this.jsonData.odoo.requester
    }
}


/* @skip-prod-transpilation */
if (import.meta.vitest) {
    const { describe, it, expect, vi } = import.meta.vitest

    /**
     * Top-up in error as the admin backend lists it for an admin wallet,
     * whose lists are empty until a test fills them.
     */
    function requestInError (row: any = {}) {
        const adminWallet = {
            lccApi: { $post: vi.fn(async () => true) },
            getCreditRequestsInError: vi.fn(async () => [] as any[]),
            getCreditRequests: vi.fn(async () => [] as any[]),
        }
        const makeRequest = (data: any) => new CreditRequest({}, adminWallet, {
            odoo: { credit_id: 7, ...data },
        })
        const request = makeRequest({
            state: "error", error_message: "No gas", retry_allowed: true, ...row,
        })
        return { request, adminWallet, makeRequest }
    }

    describe("CreditRequest in error", () => {

        it("gives the reason and asks the admin backend to retry", async () => {
            const { request, adminWallet } = requestInError()

            expect(request.isInError).toBe(true)
            expect(request.errorMessage).toBe("No gas")
            expect(request.canRetry).toBe(true)
            await request.retry()

            expect(adminWallet.lccApi.$post).toHaveBeenCalledWith(
                "/credit-request/retry", { ids: [7] }, "credit-request/0"
            )
        })

        it("tells a retried top-up that was credited", async () => {
            const { request, adminWallet, makeRequest } = requestInError()
            const other = makeRequest({ credit_id: 8, state: "error" })
            adminWallet.getCreditRequestsInError.mockResolvedValue([other])

            expect(await request.retry()).toBeNull()
        })

        it("gives a retried top-up that failed again with its new reason", async () => {
            const { request, adminWallet, makeRequest } = requestInError()
            const failed = makeRequest({ state: "error", error_message: "No gas again" })
            adminWallet.getCreditRequestsInError.mockResolvedValue([failed])

            const retried = await request.retry()

            expect(retried).toBe(failed)
            expect(retried?.errorMessage).toBe("No gas again")
        })

        it("gives a retried top-up that waits for an approval again", async () => {
            const { request, adminWallet, makeRequest } = requestInError()
            const pending = makeRequest({ state: "pending" })
            adminWallet.getCreditRequests.mockResolvedValue([pending])

            const retried = await request.retry()

            expect(retried).toBe(pending)
            expect(retried?.isInError).toBe(false)
        })

        it("cannot be retried unless the admin backend allows it", () => {
            expect(requestInError({ retry_allowed: false }).request.canRetry).toBe(false)
            expect(requestInError({ retry_allowed: undefined }).request.canRetry).toBe(false)
        })

        it("is not in error in any other state", () => {
            const { request } = requestInError({ state: "pending", error_message: "" })

            expect(request.isInError).toBe(false)
            expect(request.errorMessage).toBeNull()
            expect(request.canRetry).toBe(false)
        })

        it("fails when the admin backend refuses the retry", async () => {
            const { request, adminWallet } = requestInError()
            adminWallet.lccApi.$post.mockResolvedValue(false)

            await expect(request.retry()).rejects.toThrow("refused to retry")
            expect(adminWallet.getCreditRequestsInError).not.toHaveBeenCalled()
        })
    })
}
